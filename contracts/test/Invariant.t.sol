// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ClaimCodeVault} from "../src/ClaimCodeVault.sol";
import {MockRenewer, MockUSDC, SecretVerifier} from "./mocks/Mocks.sol";
import {Merkle} from "./utils/Merkle.sol";

contract Handler is Test {
    ClaimCodeVault public vault;
    MockUSDC public usdc;
    MockRenewer public renewer;
    MockRenewer public renewer2;
    /// A second scheme, so the list and the freeze have codes to act on.
    address public scheme;
    address public buyer = makeAddr("buyer");
    address vaultOwner;

    struct Purchase {
        bytes32 root;
        /// `address(0)`: ECDSA codes keyed by `vm.addr(firstPk + i)`. Otherwise `SecretVerifier` codes.
        address verifier;
        uint256 firstPk;
        uint256 count;
    }

    Purchase[] public purchases;
    uint256 nextPk = 1000;

    // Properties the handler checks as it goes. Each must stay false.
    bool public ecdsaRedeemFailed;
    bool public verifierRedeemWrong;
    bool public cancelFailed;
    bool public frozenToListedInOneCall;
    bool public freezeLeftPending;
    bool public boughtUnderUnlisted;

    constructor(
        ClaimCodeVault vault_,
        MockUSDC usdc_,
        MockRenewer renewer_,
        MockRenewer renewer2_,
        address scheme_,
        address vaultOwner_
    ) {
        vault = vault_;
        usdc = usdc_;
        renewer = renewer_;
        renewer2 = renewer2_;
        scheme = scheme_;
        vaultOwner = vaultOwner_;
        usdc.mint(buyer, type(uint128).max);
        vm.prank(buyer);
        usdc.approve(address(vault), type(uint256).max);
    }

    function purchaseCount() external view returns (uint256) {
        return purchases.length;
    }

    function idAt(uint256 i) external view returns (bytes32) {
        return vault.batchId(buyer, purchases[i].root);
    }

    function _secret(Purchase memory p, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("secret", p.firstPk + i));
    }

    /// The key bytes of code `i`, as its scheme reads them.
    function _key(Purchase memory p, uint256 i) internal pure returns (bytes memory) {
        if (p.verifier == address(0)) return abi.encodePacked(vm.addr(p.firstPk + i));
        return abi.encode(keccak256(abi.encode(_secret(p, i))));
    }

    function _keys(Purchase memory p) internal pure returns (bytes32[] memory keyHashes) {
        keyHashes = new bytes32[](p.count);
        for (uint256 i; i < p.count; ++i) {
            keyHashes[i] = keccak256(_key(p, i));
        }
    }

    function _status(address verifier) internal view returns (ClaimCodeVault.VerifierStatus) {
        return vault.verifierStatus(verifier);
    }

    function create(uint96 amount, uint8 count, bool underScheme) external {
        amount = uint96(bound(amount, vault.MIN_CODE_AMOUNT(), vault.maxCodeAmount()));
        Purchase memory p = Purchase(bytes32(0), underScheme ? scheme : address(0), nextPk, bound(count, 1, 9));
        nextPk += p.count;
        bytes32[] memory keyHashes = _keys(p);
        p.root = Merkle.root(p.verifier, keyHashes);
        bool listed = _status(p.verifier) == ClaimCodeVault.VerifierStatus.Listed;
        vm.prank(buyer);
        try vault.create(p.verifier, keyHashes, amount) {
            if (!listed) boughtUnderUnlisted = true;
            purchases.push(p);
        } catch {
            if (listed) boughtUnderUnlisted = true; // a listed scheme must sell
        }
    }

    /// One to three names across both renewers, spending part or all of the code.
    function redeem(uint256 which, uint256 pick, uint64 d1, uint64 d2, uint64 d3, uint8 names, bool bindRelayer)
        external
    {
        if (purchases.length == 0) return;
        Purchase memory p = purchases[which % purchases.length];
        uint256 index = pick % p.count;
        bytes32 id = vault.batchId(buyer, p.root);
        if (vault.isUsed(id, index)) return;
        (uint48 amount,,) = vault.batches(id);
        (ClaimCodeVault.Renewal[] memory list, uint256 total) = _renewals(amount, [d1, d2, d3], names);
        address relayer = makeAddr("relayer");
        ClaimCodeVault.Redeem memory r = ClaimCodeVault.Redeem({
            buyer: buyer,
            root: p.root,
            index: index,
            renewals: list,
            maxAmount: total,
            relayer: bindRelayer ? relayer : address(0),
            deadline: block.timestamp + 1
        });
        _submit(p, r, relayer);
    }

    function _renewals(uint256 amount, uint64[3] memory d, uint8 names)
        internal
        view
        returns (ClaimCodeVault.Renewal[] memory list, uint256 total)
    {
        uint256 n = bound(names, 1, 3);
        uint64 per = uint64(amount / n);
        list = new ClaimCodeVault.Renewal[](n);
        for (uint256 i; i < n; ++i) {
            uint64 duration = uint64(bound(d[i], 1, per));
            list[i] = ClaimCodeVault.Renewal(i == 0 ? address(renewer) : address(renewer2), "fuzz", duration);
            total += duration;
        }
    }

    function _submit(Purchase memory p, ClaimCodeVault.Redeem memory r, address relayer) internal {
        bytes32 digest = this.digestOf(r);
        bytes memory sig;
        if (p.verifier == address(0)) {
            (uint8 v, bytes32 rr, bytes32 s) = vm.sign(p.firstPk + r.index, digest);
            sig = abi.encodePacked(rr, s, v);
        } else {
            sig = abi.encode(_secret(p, r.index), digest);
        }
        bytes32[] memory proof = Merkle.proof(p.verifier, _keys(p), r.index);
        bytes memory key = _key(p, r.index);
        bool frozen = _status(p.verifier) == ClaimCodeVault.VerifierStatus.Frozen;
        vm.prank(relayer);
        try vault.redeem(r, p.verifier, key, sig, proof) {
            // A code redeems under any status of its scheme except frozen.
            if (frozen) verifierRedeemWrong = true;
        } catch {
            if (p.verifier == address(0)) ecdsaRedeemFailed = true;
            else if (!frozen) verifierRedeemWrong = true;
        }
    }

    /// Cancels an arbitrary set of codes in up to two purchases; already-used ones are skipped, never failing the call.
    function cancel(uint256 a, uint256 maskA, uint256 b, uint256 maskB) external {
        if (purchases.length == 0) return;
        Purchase memory pa = purchases[a % purchases.length];
        Purchase memory pb = purchases[b % purchases.length];
        ClaimCodeVault.Cancel[] memory items = new ClaimCodeVault.Cancel[](2);
        items[0] = ClaimCodeVault.Cancel(pa.root, maskA);
        items[1] = ClaimCodeVault.Cancel(pb.root, maskB);
        vm.prank(buyer);
        try vault.cancel(items) {}
        catch {
            cancelFailed = true;
        }
    }

    function sweep() external {
        if (vault.feesAccrued() == 0) return;
        vault.sweepFees();
    }

    // ------------------------------------------------- the verifier list

    function _target(bool ecdsa) internal view returns (address) {
        return ecdsa ? address(0) : scheme;
    }

    /// Runs one owner or public action on the list and checks what a single call may do.
    function _listAction(address verifier, bytes memory call, bool asOwner) internal returns (bool ok) {
        ClaimCodeVault.VerifierStatus before = _status(verifier);
        if (asOwner) vm.prank(vaultOwner);
        (ok,) = address(vault).call(call);
        if (
            ok && before == ClaimCodeVault.VerifierStatus.Frozen
                && _status(verifier) == ClaimCodeVault.VerifierStatus.Listed
        ) frozenToListedInOneCall = true;
    }

    function proposeVerifier(bool ecdsa) external {
        _listAction(_target(ecdsa), abi.encodeCall(vault.proposeVerifier, (_target(ecdsa))), true);
    }

    function activateVerifier(bool ecdsa) external {
        _listAction(_target(ecdsa), abi.encodeCall(vault.activateVerifier, (_target(ecdsa))), false);
    }

    function cancelVerifier(bool ecdsa) external {
        _listAction(_target(ecdsa), abi.encodeCall(vault.cancelVerifier, (_target(ecdsa))), true);
    }

    function removeVerifier(bool ecdsa) external {
        _listAction(_target(ecdsa), abi.encodeCall(vault.removeVerifier, (_target(ecdsa))), true);
    }

    function freezeVerifier(bool ecdsa) external {
        address verifier = _target(ecdsa);
        bool ok = _listAction(verifier, abi.encodeCall(vault.freezeVerifier, (verifier)), true);
        if (!ok) return;
        if (_status(verifier) != ClaimCodeVault.VerifierStatus.Frozen || vault.pendingVerifiers(verifier) != 0) {
            freezeLeftPending = true;
        }
    }

    /// Moves time, so proposals mature and lapse.
    function wait(uint32 by) external {
        vm.warp(block.timestamp + bound(by, 1, 3 days));
    }

    function digestOf(ClaimCodeVault.Redeem calldata r) external view returns (bytes32) {
        return vault.hashRedeem(r);
    }
}

contract InvariantTest is Test {
    ClaimCodeVault vault;
    MockUSDC usdc;
    Handler handler;
    address scheme;

    function setUp() public {
        usdc = new MockUSDC();
        MockRenewer renewer = new MockRenewer(IERC20(address(usdc)), 1);
        MockRenewer renewer2 = new MockRenewer(IERC20(address(usdc)), 1);
        address[] memory renewers = new address[](2);
        renewers[0] = address(renewer);
        renewers[1] = address(renewer2);
        vault = new ClaimCodeVault(IERC20(address(usdc)), renewers, bytes32(0), 500e6, address(this), makeAddr("fees"));
        scheme = address(new SecretVerifier());
        // The second scheme starts listed, so runs spend their time on codes that exist.
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + vault.VERIFIER_DELAY());
        vault.activateVerifier(scheme);
        handler = new Handler(vault, usdc, renewer, renewer2, scheme, address(this));
        targetContract(address(handler));
    }

    /// The vault always holds exactly every unused code's value plus the unswept fees.
    function invariant_solvent() public view {
        uint256 sum = vault.feesAccrued();
        for (uint256 i; i < handler.purchaseCount(); ++i) {
            (uint48 amount, uint8 count, uint200 used) = vault.batches(handler.idAt(i));
            uint256 unused = count;
            for (uint256 x = used; x != 0; x &= x - 1) {
                --unused;
            }
            sum += unused * amount;
        }
        assertEq(usdc.balanceOf(address(vault)), sum);
    }

    /// No used bit is ever set past a purchase's count.
    function invariant_usedBitsWithinCount() public view {
        for (uint256 i; i < handler.purchaseCount(); ++i) {
            (, uint8 count, uint200 used) = vault.batches(handler.idAt(i));
            assertEq(uint256(used) >> count, 0);
        }
    }

    function invariant_noLeftoverAllowance() public view {
        assertEq(usdc.allowance(address(vault), address(handler.renewer())), 0);
        assertEq(usdc.allowance(address(vault), address(handler.renewer2())), 0);
    }

    /// Nothing the owner does to the list stops an ECDSA code, and ECDSA is never frozen.
    function invariant_ecdsaAlwaysRedeems() public view {
        assertFalse(handler.ecdsaRedeemFailed());
        assertTrue(vault.verifierStatus(address(0)) != ClaimCodeVault.VerifierStatus.Frozen);
    }

    /// A verifier's code redeems under every status but frozen, and never while frozen.
    function invariant_onlyFreezeStopsRedeem() public view {
        assertFalse(handler.verifierRedeemWrong());
    }

    /// The buyer can always cancel, whatever the list holds.
    function invariant_cancelAlwaysWorks() public view {
        assertFalse(handler.cancelFailed());
    }

    /// Purchases go through exactly when their scheme is listed.
    function invariant_onlyListedSchemesSell() public view {
        assertFalse(handler.boughtUnderUnlisted());
    }

    /// A freeze leaves no proposal behind, and no single call lists a frozen verifier.
    function invariant_freezeHolds() public view {
        assertFalse(handler.freezeLeftPending());
        assertFalse(handler.frozenToListedInOneCall());
    }

    /// A listed scheme never has a proposal pending.
    function invariant_listedHasNoPending() public view {
        if (vault.verifierStatus(scheme) == ClaimCodeVault.VerifierStatus.Listed) {
            assertEq(vault.pendingVerifiers(scheme), 0);
        }
        if (vault.verifierStatus(address(0)) == ClaimCodeVault.VerifierStatus.Listed) {
            assertEq(vault.pendingVerifiers(address(0)), 0);
        }
    }
}
