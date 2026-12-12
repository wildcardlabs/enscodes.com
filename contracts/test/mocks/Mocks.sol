// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC7913SignatureVerifier} from "@openzeppelin/contracts/interfaces/IERC7913.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ClaimCodeVault, IETHRenewer} from "../../src/ClaimCodeVault.sol";

contract MockUSDC is ERC20, ERC20Permit {
    constructor() ERC20("USD Coin", "USDC") ERC20Permit("USD Coin") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    bytes32 private constant PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    /// USDC's permit with the signature as bytes (ERC-7597): a key's 65-byte signature, or whatever a
    /// contract account accepts through ERC-1271.
    function permit(address owner, address spender, uint256 value, uint256 deadline, bytes memory signature) external {
        require(block.timestamp <= deadline, "FiatTokenV2: permit is expired");
        bytes32 digest =
            _hashTypedDataV4(keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, _useNonce(owner), deadline)));
        require(SignatureChecker.isValidSignatureNow(owner, digest, signature), "EIP2612: invalid signature");
        _approve(owner, spender, value);
    }

    /// Like USDC's blacklist: a blocked address can't receive.
    mapping(address => bool) public blocked;

    function setBlocked(address who, bool on) external {
        blocked[who] = on;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[to], "Blacklistable: account is blacklisted");
        super._update(from, to, value);
    }
}

/// Prices every second at `rate` token units and pulls exactly the total price of a batch.
contract MockRenewer is IETHRenewer {
    IERC20 public immutable token;
    uint256 public rate;
    bytes32 public lastReferrer;
    uint256 public renewals;
    mapping(string label => uint64) public renewed;
    mapping(string label => bool) public blocked;

    constructor(IERC20 token_, uint256 rate_) {
        token = token_;
        rate = rate_;
    }

    function setRate(uint256 rate_) external {
        rate = rate_;
    }

    function setBlocked(string calldata label, bool on) external {
        blocked[label] = on;
    }

    function priceOf(RenewData[] calldata rds) public view returns (uint256 total) {
        for (uint256 i; i < rds.length; ++i) {
            total += uint256(rds[i].duration) * rate;
        }
    }

    function renewBatch(RenewData[] calldata rds, address paymentToken) external virtual {
        IERC20(paymentToken).transferFrom(msg.sender, address(this), priceOf(rds));
        for (uint256 i; i < rds.length; ++i) {
            require(!blocked[rds[i].label], "not renewable");
            renewed[rds[i].label] += rds[i].duration;
            lastReferrer = rds[i].referrer;
            renewals++;
        }
    }
}

/// Charges half of what the durations cost (e.g. a price drop between quote and send).
contract CheapRenewer is MockRenewer {
    constructor(IERC20 token_, uint256 rate_) MockRenewer(token_, rate_) {}

    function renewBatch(RenewData[] calldata rds, address paymentToken) external override {
        IERC20(paymentToken).transferFrom(msg.sender, address(this), priceOf(rds) / 2);
        renewals += rds.length;
    }
}

/// Tries to re-enter the vault during a renewal.
contract ReentrantRenewer is MockRenewer {
    ClaimCodeVault public vault;
    bytes32 public target;

    constructor(IERC20 token_, uint256 rate_) MockRenewer(token_, rate_) {}

    function arm(ClaimCodeVault vault_, bytes32 root_) external {
        vault = vault_;
        target = root_;
    }

    function renewBatch(RenewData[] calldata, address) external override {
        ClaimCodeVault.Cancel[] memory items = new ClaimCodeVault.Cancel[](1);
        items[0] = ClaimCodeVault.Cancel(target, type(uint256).max);
        vault.cancel(items);
    }
}

/// A token with only the `v, r, s` permit, like the Sepolia test USDC.
contract LegacyPermitUSDC is ERC20, ERC20Permit {
    constructor() ERC20("USD Coin", "USDC") ERC20Permit("USD Coin") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// A contract account that accepts its owner key's signature (ERC-1271) and can buy codes.
contract SmartBuyer is IERC1271 {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && recovered == signer ? IERC1271.isValidSignature.selector : bytes4(0);
    }

    function buy(
        ClaimCodeVault vault,
        address verifier,
        bytes32[] calldata keyHashes,
        uint96 amount,
        uint256 deadline,
        bytes calldata permitSignature
    ) external returns (bytes32) {
        return vault.createWithPermit(verifier, keyHashes, amount, deadline, permitSignature);
    }
}

/// A stand-in for another signature scheme. The key is the hash of a secret; a signature is the
/// secret followed by the digest it signs.
contract SecretVerifier is IERC7913SignatureVerifier {
    function verify(bytes calldata key, bytes32 hash, bytes calldata signature) external pure returns (bytes4) {
        if (key.length != 32 || signature.length != 64) return 0xffffffff;
        (bytes32 secret, bytes32 signed) = abi.decode(signature, (bytes32, bytes32));
        return keccak256(abi.encode(secret)) == bytes32(key) && signed == hash
            ? IERC7913SignatureVerifier.verify.selector
            : bytes4(0xffffffff);
    }
}

/// Accepts every signature.
contract YesVerifier is IERC7913SignatureVerifier {
    function verify(bytes calldata, bytes32, bytes calldata) external pure returns (bytes4) {
        return IERC7913SignatureVerifier.verify.selector;
    }
}

/// Answers `mode` ways that must never count as a valid signature.
contract HostileVerifier {
    enum Mode {
        Revert,
        WrongMagic,
        Empty,
        MagicOnly4Bytes,
        Magic33Bytes,
        Magic64Bytes,
        HugeReturn,
        BurnGas,
        RevertWithMagic,
        WriteState,
        Echo,
        MagicDirtyTail,
        Magic14Bytes
    }

    Mode public immutable mode;
    uint256 public counter;

    constructor(Mode mode_) {
        mode = mode_;
    }

    fallback() external {
        Mode m = mode;
        bytes32 magic = bytes32(IERC7913SignatureVerifier.verify.selector);
        if (m == Mode.WriteState) {
            counter++;
        }
        if (m == Mode.BurnGas) {
            while (true) {
                counter;
            }
        }
        assembly {
            switch m
            case 0 { revert(0, 0) }
            case 1 {
                mstore(0, shl(224, 0xffffffff))
                return(0, 32)
            }
            case 2 { return(0, 0) }
            case 3 {
                mstore(0, magic)
                return(0, 4)
            }
            case 4 {
                mstore(0, magic)
                return(0, 33)
            }
            case 5 {
                mstore(0, magic)
                mstore(32, 0)
                return(0, 64)
            }
            case 6 {
                mstore(0, magic)
                return(0, 500000)
            }
            case 8 {
                mstore(0, magic)
                revert(0, 32)
            }
            case 9 {
                mstore(0, magic)
                return(0, 32)
            }
            case 10 {
                calldatacopy(0, 0, calldatasize())
                return(0, calldatasize())
            }
            case 11 {
                mstore(0, or(magic, 1))
                return(0, 32)
            }
            case 12 {
                mstore(0, magic)
                return(0, 14)
            }
        }
    }
}
