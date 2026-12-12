// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC7913SignatureVerifier} from "@openzeppelin/contracts/interfaces/IERC7913.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Hashes} from "@openzeppelin/contracts/utils/cryptography/Hashes.sol";
import {LowLevelCall} from "@openzeppelin/contracts/utils/LowLevelCall.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @notice ENS v2 renewer interface, shared by `ETHRegistrar` and `ETHRenewerV1`.
interface IETHRenewer {
    struct RenewData {
        string label;
        uint64 duration;
        bytes32 referrer;
    }

    function renewBatch(RenewData[] calldata rds, address paymentToken) external;
}

/// @notice USDC's permit that takes the signature as bytes (ERC-7597), so the owner may be a
/// contract account as well as a key.
interface IERC7597Permit {
    function permit(address owner, address spender, uint256 value, uint256 deadline, bytes memory signature) external;
}

/// @title ClaimCodeVault
/// @notice Single-use USDC claim codes that can only pay for ENS renewals.
///
/// A code is identified by a one-time key derived from it and by the scheme that key signs with. A
/// purchase of 1 to `MAX_BATCH` codes of the same amount and scheme is one record: the codes are
/// committed as a Merkle root, and the record holds the amount, the count and one used bit per code.
/// Whoever holds a code spends it once, on up to `MAX_NAMES` names in one transaction, by signing a
/// `Redeem` message with its key and showing that the key is in the purchase. Signatures, never the
/// code, go onchain.
///
/// A scheme is named by a verifier address. `address(0)` is ECDSA, checked by the vault itself. Any
/// other address is an ERC-7913 verifier contract the owner has listed. A code keeps the scheme it
/// was bought with: the scheme is part of what the purchase commits to.
///
/// Storing one record per purchase instead of one per code matters because creating state is the
/// expensive part of a purchase (EIP-8037): a purchase fills one storage slot whatever its size.
///
/// A code has two states. Unused: the money is still the buyer's, who may cancel it at any time.
/// Used: it holds nothing. There is no expiry and no partial balance: whatever a redemption does not
/// spend goes back to the buyer in the same transaction, or is kept for them if it can't be sent.
contract ClaimCodeVault is EIP712, Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @dev One storage slot per purchase. `count` is never zero for a purchase that exists, and it
    /// stays set after every code is used, so the same purchase can never be recreated.
    struct Batch {
        /// Value of each code.
        uint48 amount;
        uint8 count;
        /// Bit `i` is set once code `i` has been redeemed or cancelled.
        uint200 used;
    }

    /// @dev One slot, read and written once per purchase.
    struct Config {
        uint96 maxCodeAmount;
        uint128 fees;
        bool paused;
    }

    struct Renewal {
        address renewer;
        string label;
        uint64 duration;
    }

    struct Redeem {
        /// The purchase the code is in: its buyer and the root of its codes.
        address buyer;
        bytes32 root;
        /// The code's position in the purchase.
        uint256 index;
        /// Renewals on the same renewer must be next to each other; each run is one `renewBatch`.
        Renewal[] renewals;
        /// The most the whole redemption may spend. At most the code's amount.
        uint256 maxAmount;
        address relayer; // address(0): anyone may submit
        uint256 deadline;
    }

    struct Cancel {
        bytes32 root;
        /// Bit `i` set: cancel code `i`. Bits for codes already used, or past the count, are ignored.
        uint256 mask;
    }

    /// @dev `Listed`: new purchases and redemptions. `Delisted`: redemptions only. `Frozen`: neither.
    enum VerifierStatus {
        None,
        Listed,
        Delisted,
        Frozen
    }

    bytes32 public constant RENEWAL_TYPEHASH = keccak256("Renewal(address renewer,string label,uint64 duration)");
    bytes32 public constant REDEEM_TYPEHASH = keccak256(
        "Redeem(address buyer,bytes32 root,uint256 index,Renewal[] renewals,uint256 maxAmount,address relayer,uint256 deadline)Renewal(address renewer,string label,uint64 duration)"
    );

    /// @notice Wait between proposing a renewer and it becoming usable.
    uint256 public constant RENEWER_DELAY = 2 days;
    /// @notice How long after its delay a proposal can still be activated. After that it lapses.
    uint256 public constant RENEWER_WINDOW = 7 days;
    /// @notice Wait between proposing a verifier and it becoming usable. Unfreezing waits as long.
    uint256 public constant VERIFIER_DELAY = 2 days;
    /// @notice How long after its delay a verifier proposal can still be activated.
    uint256 public constant VERIFIER_WINDOW = 7 days;
    /// @notice Most codes in one purchase. A purchase's used bits share its storage slot.
    uint256 public constant MAX_BATCH = 200;
    /// @notice Most names one code can renew.
    uint256 public constant MAX_NAMES = 10;
    /// @notice Smallest code: 1 USDC.
    uint96 public constant MIN_CODE_AMOUNT = 1e6;
    /// @notice Protocol fee per code: 0.05 USDC, paid at purchase on top of the code's value.
    uint256 public constant PROTOCOL_FEE = 0.05e6;

    IERC20 public immutable usdc;
    bytes32 public immutable referrer;
    /// @notice Where collected protocol fees go when swept. Fixed at deploy.
    address public immutable feeRecipient;

    Config internal _config;

    /// @notice Purchases, by `batchId(buyer, root)`.
    mapping(bytes32 id => Batch) public batches;
    mapping(address renewer => bool) public isRenewer;
    mapping(address renewer => uint256 activatesAt) public pendingRenewers;
    /// @notice Signature schemes, by verifier address. `address(0)` is the vault's own ECDSA check.
    mapping(address verifier => VerifierStatus) public verifierStatus;
    mapping(address verifier => uint256 activatesAt) public pendingVerifiers;
    /// @notice Redemption leftovers that could not be sent to a buyer, kept for the buyer to claim.
    mapping(address buyer => uint256) public refundsOwed;

    event Created(
        bytes32 indexed id, address indexed buyer, address indexed verifier, uint256 amount, uint256 count, bytes32 root
    );
    /// @notice One per code in a purchase, so a code can be found by its key alone.
    event Issued(bytes32 indexed keyHash, bytes32 id, uint256 index);
    /// @param spent USDC paid to ENS. @param refunded The rest of the code, returned to the buyer.
    event Redeemed(
        bytes32 indexed id, bytes32 indexed keyHash, uint256 index, Renewal[] renewals, uint256 spent, uint256 refunded
    );
    /// @param mask The codes cancelled by this call, one bit each.
    event Cancelled(bytes32 indexed id, address indexed buyer, uint256 mask, uint256 refunded);
    /// @notice A redemption's leftover could not be sent to the buyer and is kept for them instead.
    event RefundOwed(address indexed buyer, uint256 amount);
    event RefundClaimed(address indexed buyer, uint256 amount);
    event FeesSwept(address indexed to, uint256 amount);
    event RenewerProposed(address indexed renewer, uint256 activatesAt);
    event RenewerAdded(address indexed renewer);
    event RenewerCancelled(address indexed renewer);
    event RenewerRemoved(address indexed renewer);
    event VerifierProposed(address indexed verifier, uint256 activatesAt);
    /// @notice The verifier is listed: new purchases may name it.
    event VerifierAdded(address indexed verifier);
    event VerifierCancelled(address indexed verifier);
    /// @notice No new purchases may name the verifier. Its existing codes still redeem.
    event VerifierRemoved(address indexed verifier);
    event VerifierFrozen(address indexed verifier);
    /// @notice The verifier's existing codes redeem again. It is not listed.
    event VerifierUnfrozen(address indexed verifier);
    event MaxCodeAmountSet(uint96 amount);
    event Paused();
    event Unpaused();

    error BatchExists();
    error UnknownCode();
    error CodeUsed();
    error BadAmount();
    error BadCode();
    error BadCodeSignature();
    error SignatureExpired();
    error NotRenewer();
    error AlreadyRenewer();
    error WrongRelayer();
    error BadRenewals();
    error InsufficientBalance();
    error Overspent();
    error RenewerNotReady();
    error BadBatch();
    error BadFee();
    error IsPaused();
    error NothingToSweep();
    error NothingOwed();
    error CannotRenounce();
    error NotVerifier();
    error AlreadyVerifier();
    error VerifierNotReady();
    error NoVerifierCode();
    error NoRenewerCode();
    error FrozenVerifier();
    error CannotFreeze();

    constructor(
        IERC20 usdc_,
        address[] memory renewers,
        bytes32 referrer_,
        uint96 maxCodeAmount_,
        address owner_,
        address feeRecipient_
    ) EIP712("ENS Claim Code", "2") Ownable(owner_) {
        if (feeRecipient_ == address(0)) revert BadFee();
        usdc = usdc_;
        referrer = referrer_;
        feeRecipient = feeRecipient_;
        _setMaxCodeAmount(maxCodeAmount_);
        for (uint256 i; i < renewers.length; ++i) {
            isRenewer[renewers[i]] = true;
            emit RenewerAdded(renewers[i]);
        }
        verifierStatus[address(0)] = VerifierStatus.Listed;
        emit VerifierAdded(address(0));
    }

    // ---------------------------------------------------------------- buy

    /// @notice Fund 1 to `MAX_BATCH` new codes of the same amount with one USDC transfer. Needs an
    /// allowance of `(amount + PROTOCOL_FEE) * keyHashes.length`.
    /// @param verifier The scheme the codes' keys sign with: `address(0)` for ECDSA, or a listed
    ///        verifier contract.
    /// @param keyHashes `keyHashOf` each code's key, in the order the codes are numbered. For ECDSA
    ///        the key is the 20 bytes of the signing address.
    /// @return id The purchase, `batchId(msg.sender, rootOf(verifier, keyHashes))`.
    function create(address verifier, bytes32[] calldata keyHashes, uint96 amount)
        external
        nonReentrant
        returns (bytes32 id)
    {
        return _create(verifier, keyHashes, amount);
    }

    /// @notice Same as `create`, with a USDC permit instead of a prior approval. The permit's
    /// signature is passed as bytes (ERC-7597). A permit that fails, or was already submitted by
    /// someone else, is ignored; the transfer still needs the allowance.
    function createWithPermit(
        address verifier,
        bytes32[] calldata keyHashes,
        uint96 amount,
        uint256 permitDeadline,
        bytes calldata permitSignature
    ) external nonReentrant returns (bytes32 id) {
        uint256 total = (uint256(amount) + PROTOCOL_FEE) * keyHashes.length;
        try IERC7597Permit(address(usdc)).permit(msg.sender, address(this), total, permitDeadline, permitSignature) {}
            catch {}
        return _create(verifier, keyHashes, amount);
    }

    function _create(address verifier, bytes32[] calldata keyHashes, uint96 amount) internal returns (bytes32 id) {
        uint256 n = keyHashes.length;
        if (n == 0 || n > MAX_BATCH) revert BadBatch();
        Config memory cfg = _config;
        if (cfg.paused) revert IsPaused();
        if (amount < MIN_CODE_AMOUNT || amount > cfg.maxCodeAmount) revert BadAmount();
        if (verifierStatus[verifier] != VerifierStatus.Listed) revert NotVerifier();

        // The purchase is keyed by its buyer, so nobody else can register these codes first.
        bytes32 root = rootOf(verifier, keyHashes);
        id = batchId(msg.sender, root);
        Batch storage b = batches[id];
        if (b.count != 0) revert BatchExists();
        b.amount = uint48(amount);
        b.count = uint8(n);
        emit Created(id, msg.sender, verifier, amount, n, root);
        for (uint256 i; i < n; ++i) {
            emit Issued(keyHashes[i], id, i);
        }

        // Book the fees and pull value plus fees in one transfer.
        uint256 fees = PROTOCOL_FEE * n;
        _config.fees = cfg.fees + uint128(fees);
        usdc.safeTransferFrom(msg.sender, address(this), uint256(amount) * n + fees);
    }

    /// @notice The key of a purchase.
    function batchId(address buyer, bytes32 root) public pure returns (bytes32) {
        return keccak256(abi.encode(buyer, root));
    }

    /// @notice What a purchase commits to for one code: the hash of the key's bytes, exactly as the
    /// scheme reads them. For ECDSA that is the 20 bytes of the signing address, not a padded word.
    function keyHashOf(bytes calldata key) external pure returns (bytes32) {
        return keccak256(key);
    }

    /// @notice A code's leaf: its position, its scheme and its key. 84 bytes, so it can never be
    /// mistaken for an inner node, which hashes 64.
    function leafOf(uint256 index, address verifier, bytes32 keyHash) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(index, verifier, keyHash));
    }

    /// @notice The Merkle root of a purchase's codes. Leaves are paired left to right, a node
    /// without a partner moves up unchanged, and a pair is hashed in sorted order.
    function rootOf(address verifier, bytes32[] calldata keyHashes) public pure returns (bytes32) {
        uint256 n = keyHashes.length;
        if (n == 0 || n > MAX_BATCH) revert BadBatch();
        bytes32[] memory layer = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            if (keyHashes[i] == bytes32(0)) revert BadCode();
            layer[i] = leafOf(i, verifier, keyHashes[i]);
        }
        while (n > 1) {
            uint256 half = n / 2;
            for (uint256 i; i < half; ++i) {
                layer[i] = Hashes.commutativeKeccak256(layer[2 * i], layer[2 * i + 1]);
            }
            if (n % 2 == 1) {
                layer[half] = layer[n - 1];
                n = half + 1;
            } else {
                n = half;
            }
        }
        return layer[0];
    }

    /// @notice Whether code `index` of a purchase has been redeemed or cancelled. Reverts for a code
    /// the purchase does not have, so `false` always means a code that exists and has been neither
    /// redeemed nor cancelled.
    function isUsed(bytes32 id, uint256 index) external view returns (bool) {
        Batch storage b = batches[id];
        if (index >= b.count) revert UnknownCode();
        return b.used & (1 << index) != 0;
    }

    // ------------------------------------------------------------- redeem

    /// @notice Spend a code, once, on up to `MAX_NAMES` ENS renewals, authorized by the code key's
    /// signature. Either every renewal succeeds or the code stays unused. Whatever is not spent
    /// goes back to the buyer.
    /// @param verifier The scheme the code was bought with.
    /// @param key The code's key, as its scheme reads it. For ECDSA, the 20 bytes of its address.
    /// @param signature The key's signature of `hashRedeem(r)`. For ECDSA, 65 bytes.
    /// @param proof The Merkle proof that the key is code `r.index` of the purchase. Empty for a
    ///        purchase of one code.
    function redeem(
        Redeem calldata r,
        address verifier,
        bytes calldata key,
        bytes calldata signature,
        bytes32[] calldata proof
    ) external nonReentrant {
        (bytes32 id, uint256 amount) = _open(r);
        bytes32 keyHash = _prove(r, verifier, key, signature, proof);
        batches[id].used |= uint200(1 << r.index);
        _settle(r, id, keyHash, amount);
    }

    /// @dev Pays for the renewals and returns the rest of the code to the buyer.
    function _settle(Redeem calldata r, bytes32 id, bytes32 keyHash, uint256 amount) internal {
        uint256 spent = _renew(r);
        // Every unit leaving a code goes to a renewer or back to the buyer, never to the caller. If
        // the buyer can't receive USDC right now (for example a blocked address), the leftover is
        // kept for them, so the holder's redemption still goes through.
        uint256 refund = amount - spent;
        if (refund > 0 && !usdc.trySafeTransfer(r.buyer, refund)) {
            refundsOwed[r.buyer] += refund;
            emit RefundOwed(r.buyer, refund);
        }
        emit Redeemed(id, keyHash, r.index, r.renewals, spent, refund);
    }

    /// @notice Take redemption leftovers that could not be sent when the codes were redeemed.
    function claimRefund() external nonReentrant {
        uint256 amount = refundsOwed[msg.sender];
        if (amount == 0) revert NothingOwed();
        refundsOwed[msg.sender] = 0;
        usdc.safeTransfer(msg.sender, amount);
        emit RefundClaimed(msg.sender, amount);
    }

    /// @dev Checks everything about a redemption except who signed it. Returns the purchase and the
    /// code's value.
    function _open(Redeem calldata r) internal view returns (bytes32 id, uint256 amount) {
        id = batchId(r.buyer, r.root);
        Batch storage b = batches[id];
        if (r.index >= b.count) revert UnknownCode();
        if (b.used & (1 << r.index) != 0) revert CodeUsed();
        if (block.timestamp > r.deadline) revert SignatureExpired();
        if (r.relayer != address(0) && r.relayer != msg.sender) revert WrongRelayer();
        if (r.renewals.length == 0 || r.renewals.length > MAX_NAMES) revert BadRenewals();
        amount = b.amount;
        if (r.maxAmount > amount) revert InsufficientBalance();
    }

    /// @dev Checks that `key` under `verifier` is the code committed at this position, then that it
    /// signed the redemption. The position is checked first, so a verifier is only ever called for
    /// a code that was bought with it.
    function _prove(
        Redeem calldata r,
        address verifier,
        bytes calldata key,
        bytes calldata signature,
        bytes32[] calldata proof
    ) internal view returns (bytes32 keyHash) {
        keyHash = keccak256(key);
        if (!MerkleProof.verifyCalldata(proof, r.root, leafOf(r.index, verifier, keyHash))) revert BadCodeSignature();
        if (!_signed(verifier, key, hashRedeem(r), signature)) revert BadCodeSignature();
    }

    /// @dev Whether `key` signed `digest` under the scheme `verifier`.
    function _signed(address verifier, bytes calldata key, bytes32 digest, bytes calldata signature)
        internal
        view
        returns (bool)
    {
        // ECDSA, checked here: the key is an address and the signature must recover to it.
        if (verifier == address(0)) {
            if (key.length != 20) return false;
            (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, signature);
            return err == ECDSA.RecoverError.NoError && signer == address(bytes20(key));
        }
        if (verifierStatus[verifier] == VerifierStatus.Frozen) revert FrozenVerifier();
        // A read-only call. The answer counts only if the call succeeded and returned exactly the
        // one word ERC-7913 defines. Whatever the verifier returns, no more than two words are copied.
        (bool ok, bytes32 answer,) = LowLevelCall.staticcallReturn64Bytes(
            verifier, abi.encodeCall(IERC7913SignatureVerifier.verify, (key, digest, signature))
        );
        return ok && LowLevelCall.returnDataSize() == 32 && answer == bytes32(IERC7913SignatureVerifier.verify.selector);
    }

    /// @dev Pays for the renewals, one `renewBatch` per run of the same renewer. Returns what ENS
    /// actually charged, which can never exceed `r.maxAmount`.
    function _renew(Redeem calldata r) internal returns (uint256 spent) {
        uint256 n = r.renewals.length;
        uint256 balance = usdc.balanceOf(address(this));
        uint256 budget = r.maxAmount;
        for (uint256 i; i < n;) {
            address renewer = r.renewals[i].renewer;
            if (!isRenewer[renewer]) revert NotRenewer();
            uint256 end = i + 1;
            while (end < n && r.renewals[end].renewer == renewer) ++end;

            IETHRenewer.RenewData[] memory rds = new IETHRenewer.RenewData[](end - i);
            for (uint256 k = i; k < end; ++k) {
                rds[k - i] = IETHRenewer.RenewData(r.renewals[k].label, r.renewals[k].duration, referrer);
            }

            // The renewer can take no more than what is left of the signed maximum.
            usdc.forceApprove(renewer, budget);
            IETHRenewer(renewer).renewBatch(rds, address(usdc));
            uint256 left = usdc.balanceOf(address(this));
            uint256 spentHere = balance - left;
            if (spentHere > budget) revert Overspent();
            // No allowance outlives the call, whatever the renewer did with it.
            usdc.forceApprove(renewer, 0);
            budget -= spentHere;
            balance = left;
            i = end;
        }
        spent = r.maxAmount - budget;
    }

    /// @notice EIP-712 digest the code key signs for `r`.
    function hashRedeem(Redeem calldata r) public view returns (bytes32) {
        uint256 n = r.renewals.length;
        bytes32[] memory hashes = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            Renewal calldata x = r.renewals[i];
            hashes[i] = keccak256(abi.encode(RENEWAL_TYPEHASH, x.renewer, keccak256(bytes(x.label)), x.duration));
        }
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    REDEEM_TYPEHASH,
                    r.buyer,
                    r.root,
                    r.index,
                    keccak256(abi.encodePacked(hashes)),
                    r.maxAmount,
                    r.relayer,
                    r.deadline
                )
            )
        );
    }

    // ------------------------------------------------------------- cancel

    /// @notice The buyer takes back unused codes, at any time, from one or more of their purchases,
    /// refunded in one transfer. The codes stop working. Codes used in the meantime (for example a
    /// recipient redeemed one while this was pending) are skipped rather than failing the call, even
    /// when that leaves nothing to cancel.
    /// @return cancelled How many codes were cancelled.
    function cancel(Cancel[] calldata items) external nonReentrant returns (uint256 cancelled) {
        if (items.length == 0 || items.length > MAX_BATCH) revert BadBatch();
        uint256 total;
        for (uint256 i; i < items.length; ++i) {
            // Keyed by the caller: someone else's purchase is simply not found.
            bytes32 id = batchId(msg.sender, items[i].root);
            Batch storage b = batches[id];
            uint256 count = b.count;
            if (count == 0) revert UnknownCode();
            uint256 used = b.used;
            uint256 fresh = items[i].mask & ((1 << count) - 1) & ~used;
            if (fresh == 0) continue;
            b.used = uint200(used | fresh);
            uint256 n = _popcount(fresh);
            uint256 refund = n * b.amount;
            cancelled += n;
            total += refund;
            emit Cancelled(id, msg.sender, fresh, refund);
        }
        if (total > 0) usdc.safeTransfer(msg.sender, total);
    }

    function _popcount(uint256 x) internal pure returns (uint256 n) {
        while (x != 0) {
            x &= x - 1;
            ++n;
        }
    }

    // --------------------------------------------------------------- fees

    /// @notice Protocol fees collected and not yet swept.
    function feesAccrued() external view returns (uint256) {
        return _config.fees;
    }

    /// @notice Send the collected protocol fees to `feeRecipient`. Anyone may call it.
    function sweepFees() external nonReentrant {
        uint256 amount = _config.fees;
        if (amount == 0) revert NothingToSweep();
        _config.fees = 0;
        usdc.safeTransfer(feeRecipient, amount);
        emit FeesSwept(feeRecipient, amount);
    }

    // -------------------------------------------------------------- admin

    /// @notice Largest amount a single code may be created with. Owner-set beta cap.
    function maxCodeAmount() external view returns (uint96) {
        return _config.maxCodeAmount;
    }

    function paused() external view returns (bool) {
        return _config.paused;
    }

    /// @notice Start the timelock for a new renewer, which must be a contract. It can be activated
    /// during `RENEWER_WINDOW` after the delay, then the proposal lapses. An active renewer cannot
    /// be proposed, so no proposal outlives its removal.
    function proposeRenewer(address renewer) external onlyOwner {
        if (isRenewer[renewer]) revert AlreadyRenewer();
        if (!_hasOwnCode(renewer)) revert NoRenewerCode();
        uint256 activatesAt = block.timestamp + RENEWER_DELAY;
        pendingRenewers[renewer] = activatesAt;
        emit RenewerProposed(renewer, activatesAt);
    }

    /// @notice Anyone may activate a proposed renewer once its delay has passed, until the proposal
    /// lapses `RENEWER_WINDOW` later.
    function activateRenewer(address renewer) external {
        uint256 activatesAt = pendingRenewers[renewer];
        if (activatesAt == 0 || block.timestamp < activatesAt || block.timestamp > activatesAt + RENEWER_WINDOW) {
            revert RenewerNotReady();
        }
        if (!_hasOwnCode(renewer)) revert NoRenewerCode();
        delete pendingRenewers[renewer];
        isRenewer[renewer] = true;
        emit RenewerAdded(renewer);
    }

    /// @notice Withdraw a proposal before it is activated, so a wrong address never becomes a renewer.
    function cancelRenewer(address renewer) external onlyOwner {
        if (pendingRenewers[renewer] == 0) revert RenewerNotReady();
        delete pendingRenewers[renewer];
        emit RenewerCancelled(renewer);
    }

    /// @notice Stop a renewer at once, for example one ENS has replaced or that misbehaves. It can
    /// take no USDC: codes stay with their buyers and can be redeemed through the other renewers
    /// or cancelled. Adding it back goes through the delay again.
    function removeRenewer(address renewer) external onlyOwner {
        if (!isRenewer[renewer]) revert NotRenewer();
        delete isRenewer[renewer];
        delete pendingRenewers[renewer];
        emit RenewerRemoved(renewer);
    }

    /// @notice Start the timelock for a verifier. It can be activated during `VERIFIER_WINDOW`
    /// after the delay, then the proposal lapses. A listed verifier cannot be proposed.
    function proposeVerifier(address verifier) external onlyOwner {
        if (verifierStatus[verifier] == VerifierStatus.Listed) revert AlreadyVerifier();
        _requireVerifierCode(verifier);
        uint256 activatesAt = block.timestamp + VERIFIER_DELAY;
        pendingVerifiers[verifier] = activatesAt;
        emit VerifierProposed(verifier, activatesAt);
    }

    /// @notice Anyone may activate a proposed verifier once its delay has passed, until the proposal
    /// lapses `VERIFIER_WINDOW` later. A frozen verifier is unfrozen, not listed: its codes redeem
    /// again, and listing it takes another proposal and another delay.
    function activateVerifier(address verifier) external {
        uint256 activatesAt = pendingVerifiers[verifier];
        if (activatesAt == 0 || block.timestamp < activatesAt || block.timestamp > activatesAt + VERIFIER_WINDOW) {
            revert VerifierNotReady();
        }
        _requireVerifierCode(verifier);
        delete pendingVerifiers[verifier];
        if (verifierStatus[verifier] == VerifierStatus.Frozen) {
            verifierStatus[verifier] = VerifierStatus.Delisted;
            emit VerifierUnfrozen(verifier);
        } else {
            verifierStatus[verifier] = VerifierStatus.Listed;
            emit VerifierAdded(verifier);
        }
    }

    /// @notice Withdraw a proposal before it is activated.
    function cancelVerifier(address verifier) external onlyOwner {
        if (pendingVerifiers[verifier] == 0) revert VerifierNotReady();
        delete pendingVerifiers[verifier];
        emit VerifierCancelled(verifier);
    }

    /// @notice Stop new purchases under a scheme at once. Codes already bought with it still
    /// redeem. Listing it again goes through the delay.
    function removeVerifier(address verifier) external onlyOwner {
        if (verifierStatus[verifier] != VerifierStatus.Listed) revert NotVerifier();
        verifierStatus[verifier] = VerifierStatus.Delisted;
        emit VerifierRemoved(verifier);
    }

    /// @notice Stop a verifier contract at once: no new purchases, and its codes cannot be redeemed
    /// until it is unfrozen. Buyers can still cancel them. Works whatever the verifier's status and
    /// withdraws any proposal for it, including a proposal to unfreeze it. The vault's own ECDSA
    /// check can never be frozen.
    function freezeVerifier(address verifier) external onlyOwner {
        if (verifier == address(0)) revert CannotFreeze();
        // On a verifier that is already frozen there is only a pending unfreeze left to withdraw.
        if (verifierStatus[verifier] == VerifierStatus.Frozen && pendingVerifiers[verifier] == 0) {
            revert FrozenVerifier();
        }
        verifierStatus[verifier] = VerifierStatus.Frozen;
        delete pendingVerifiers[verifier];
        emit VerifierFrozen(verifier);
    }

    /// @dev A verifier is a contract. `address(0)`, the vault's own check, is the one exception.
    function _requireVerifierCode(address verifier) private view {
        if (verifier != address(0) && !_hasOwnCode(verifier)) revert NoVerifierCode();
    }

    /// @dev Whether `account` is a contract with code of its own. An account that delegates to other
    /// code (EIP-7702) is not: it holds the 23 bytes `0xef0100` and an address, and its key can point
    /// it somewhere else at any time.
    function _hasOwnCode(address account) private view returns (bool) {
        uint256 size = account.code.length;
        return size != 0 && !(size == 23 && bytes3(account.code) == 0xef0100);
    }

    /// @notice Ownership cannot be given up: pausing, the cap, renewers and verifiers always need an
    /// owner.
    function renounceOwnership() public pure override {
        revert CannotRenounce();
    }

    function setMaxCodeAmount(uint96 amount) external onlyOwner {
        _setMaxCodeAmount(amount);
    }

    /// @dev Between the smallest code and what a code can hold, so the cap never blocks every purchase.
    function _setMaxCodeAmount(uint96 amount) private {
        if (amount < MIN_CODE_AMOUNT || amount > type(uint48).max) revert BadAmount();
        _config.maxCodeAmount = amount;
        emit MaxCodeAmountSet(amount);
    }

    /// @notice Pausing stops new codes only. Redeem and cancel always work.
    function pause() external onlyOwner {
        _config.paused = true;
        emit Paused();
    }

    function unpause() external onlyOwner {
        _config.paused = false;
        emit Unpaused();
    }
}
