// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ClaimCodeVault, IERC7597Permit} from "../src/ClaimCodeVault.sol";

interface IPermitToken {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address owner) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// Deploys the vault with the ENS v2 renewers and USDC for the current chain.
///
///   forge script script/Deploy.s.sol --rpc-url <url> --broadcast [--account <keystore>]
///
/// Required env: OWNER, the vault's owner, and FEE_RECIPIENT, the address collected protocol fees are
/// swept to (fixed for this deployment). Both are required so neither can fall back to whatever sender
/// forge happens to use.
/// Optional env: MAX_CODE_AMOUNT in USDC units (default 500000000, 500 USDC),
/// REFERRER (bytes32, default: FEE_RECIPIENT as an address in the low 20 bytes, the form ENS referral
/// programs read). A value that is set but cannot be read stops the deploy: the referrer is fixed for
/// the life of the vault, so it must never fall back to the default unnoticed.
/// The protocol fee itself is fixed in the contract: 0.05 USDC per code.
contract Deploy is Script {
    function run() external returns (ClaimCodeVault vault) {
        (address usdc, address registrar, address renewerV1) = _addresses(block.chainid);
        address[] memory renewers = new address[](2);
        renewers[0] = registrar;
        renewers[1] = renewerV1;

        uint96 maxCode = _maxCodeAmount();

        // Renewers are trusted from the start, so an address with no contract there must stop the deploy.
        require(usdc.code.length > 0, "no contract at the USDC address");
        require(registrar.code.length > 0, "no contract at the ETHRegistrar address");
        require(renewerV1.code.length > 0, "no contract at the ETHRenewerV1 address");

        // `createWithPermit` passes the permit's signature as bytes. Mainnet USDC takes that form; a
        // token that does not would leave buyers with approvals only, so it stops a mainnet deploy.
        if (!_takesBytesPermit(usdc)) {
            require(block.chainid != 1 && block.chainid != 31337, "USDC here has no bytes permit (ERC-7597)");
            console.log("warning: this token has no bytes permit; createWithPermit will need a prior approval");
        }

        address owner = vm.envAddress("OWNER");
        address feeRecipient = vm.envAddress("FEE_RECIPIENT");
        bytes32 referrer = _referrer(feeRecipient);
        vm.startBroadcast();
        vault = new ClaimCodeVault(IERC20(usdc), renewers, referrer, maxCode, owner, feeRecipient);
        vm.stopBroadcast();

        console.log("ClaimCodeVault", address(vault));
        console.log("deploy block", block.number);
        console.log("fee recipient", feeRecipient);
        console.logBytes32(referrer);
    }

    /// MAX_CODE_AMOUNT, or 500 USDC when it is not set.
    function _maxCodeAmount() internal view returns (uint96) {
        uint256 amount = vm.envExists("MAX_CODE_AMOUNT") ? vm.envUint("MAX_CODE_AMOUNT") : 500e6;
        // Outside this range every purchase would fail: below the smallest code (the vault's MIN_CODE_AMOUNT,
        // 1 USDC), or above what a code can hold.
        require(amount >= 1e6 && amount <= type(uint48).max, "MAX_CODE_AMOUNT is in USDC units: 500 USDC is 500000000");
        return uint96(amount);
    }

    /// REFERRER, or the fee recipient's address when it is not set.
    function _referrer(address feeRecipient) internal view returns (bytes32) {
        return vm.envExists("REFERRER") ? vm.envBytes32("REFERRER") : bytes32(uint256(uint160(feeRecipient)));
    }

    /// Signs a real permit with a throwaway key and checks, in simulation only, that the token's
    /// bytes permit sets the allowance. Nothing here is broadcast. The key and the spender are fresh
    /// random values on every run, so nothing onchain can be prepared against them. A token that
    /// lacks any function the check reads is a token without a bytes permit.
    function _takesBytesPermit(address usdc) internal returns (bool) {
        uint256 pk = vm.randomUint(1, type(uint128).max);
        address holder = vm.addr(pk);
        address spender = vm.randomAddress();
        uint256 deadline = block.timestamp + 1 hours;
        (bool readable, bytes32 digest) = _permitDigest(usdc, holder, spender, deadline);
        if (!readable) return false;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        try IERC7597Permit(usdc).permit(holder, spender, 1, deadline, abi.encodePacked(r, s, v)) {
            (bool ok, bytes32 allowance) = _read(usdc, abi.encodeCall(IPermitToken.allowance, (holder, spender)));
            return ok && uint256(allowance) == 1;
        } catch {
            return false;
        }
    }

    /// What `holder` signs to let `spender` take one unit, if the token has what a permit needs and
    /// the allowance starts at zero.
    function _permitDigest(address usdc, address holder, address spender, uint256 deadline)
        private
        view
        returns (bool ok, bytes32 digest)
    {
        (bool hasAllowance, bytes32 allowance) = _read(usdc, abi.encodeCall(IPermitToken.allowance, (holder, spender)));
        (bool hasNonces, bytes32 nonce) = _read(usdc, abi.encodeCall(IPermitToken.nonces, (holder)));
        (bool hasSeparator, bytes32 separator) = _read(usdc, abi.encodeCall(IPermitToken.DOMAIN_SEPARATOR, ()));
        if (!hasAllowance || !hasNonces || !hasSeparator || allowance != 0) return (false, 0);
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                holder,
                spender,
                uint256(1),
                nonce,
                deadline
            )
        );
        return (true, keccak256(abi.encodePacked("\x19\x01", separator, structHash)));
    }

    /// One word read from `token`, and whether the token answered with exactly one word.
    function _read(address token, bytes memory call) private view returns (bool ok, bytes32 word) {
        bytes memory answer;
        (ok, answer) = token.staticcall(call);
        ok = ok && answer.length == 32;
        if (ok) word = bytes32(answer);
    }

    /// Same addresses as ens-budget's `addresses` export.
    function _addresses(uint256 chainId) internal pure returns (address, address, address) {
        // 31337: local anvil fork of mainnet (see scripts/local-fork.sh).
        if (chainId == 1 || chainId == 31337) {
            return (
                0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48,
                0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81,
                0x56c447F308F463A01121C41E72b0E7e7557fCb68
            );
        }
        if (chainId == 11155111) {
            return (
                0x240b0316Df57887DBBE58b586508b19e633a14aa,
                0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3,
                0xf2ece44980778966b8a0FccB3A9E339440f6e045
            );
        }
        revert("unsupported chain");
    }
}
