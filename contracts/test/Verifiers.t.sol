// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {stdStorage, StdStorage} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ClaimCodeVault} from "../src/ClaimCodeVault.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {
    HostileVerifier,
    LegacyPermitUSDC,
    MockRenewer,
    SecretVerifier,
    SmartBuyer,
    YesVerifier
} from "./mocks/Mocks.sol";
import {Merkle} from "./utils/Merkle.sol";
import {VaultBase} from "./ClaimCodeVault.t.sol";

/// Shared helpers for a second scheme: `SecretVerifier`, whose key is the hash of a secret.
abstract contract VerifierBase is VaultBase {
    SecretVerifier secretVerifier;
    address scheme;

    function setUp() public virtual override {
        super.setUp();
        secretVerifier = new SecretVerifier();
        scheme = address(secretVerifier);
    }

    function list(address verifier) internal {
        vm.prank(owner);
        vault.proposeVerifier(verifier);
        vm.warp(block.timestamp + vault.VERIFIER_DELAY());
        vault.activateVerifier(verifier);
    }

    function status(address verifier) internal view returns (ClaimCodeVault.VerifierStatus) {
        return vault.verifierStatus(verifier);
    }

    function secretOf(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("secret", i));
    }

    /// The key `SecretVerifier` reads for secret `i`.
    function secretKey(uint256 i) internal pure returns (bytes memory) {
        return abi.encode(keccak256(abi.encode(secretOf(i))));
    }

    function secretKeys(uint256 n) internal pure returns (bytes32[] memory out) {
        out = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = keccak256(secretKey(i));
        }
    }

    /// The buyer buys `n` codes under `verifier` whose keys are the `SecretVerifier` keys 0..n-1.
    function buyUnder(address verifier, uint256 n, uint96 amount) internal returns (bytes32 root, bytes32 id) {
        bytes32[] memory keyHashes = secretKeys(n);
        root = Merkle.root(verifier, keyHashes);
        vm.prank(buyer);
        id = vault.create(verifier, keyHashes, amount);
    }

    function secretSig(uint256 i, ClaimCodeVault.Redeem memory r) internal view returns (bytes memory) {
        return abi.encode(secretOf(i), this.digestOf(r));
    }

    function redeemUnder(address verifier, uint256 n, ClaimCodeVault.Redeem memory r, bytes memory sig) internal {
        vault.redeem(r, verifier, secretKey(r.index), sig, Merkle.proof(verifier, secretKeys(n), r.index));
    }
}

contract VerifierListTest is VerifierBase {
    function test_constructor_listsEcdsaOnly() public {
        assertEq(uint256(status(ECDSA_SCHEME)), uint256(ClaimCodeVault.VerifierStatus.Listed));
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.None));
        assertEq(vault.VERIFIER_DELAY(), vault.RENEWER_DELAY());
        assertEq(vault.VERIFIER_WINDOW(), vault.RENEWER_WINDOW());

        address[] memory renewers = new address[](0);
        vm.expectEmit();
        emit ClaimCodeVault.VerifierAdded(address(0));
        new ClaimCodeVault(IERC20(address(usdc)), renewers, REFERRER, 500e6, owner, fees);
    }

    function test_verifierTimelock() public {
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierProposed(scheme, block.timestamp + 2 days);
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        assertEq(vault.pendingVerifiers(scheme), block.timestamp + 2 days);

        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);

        vm.warp(block.timestamp + 1);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierAdded(scheme);
        vm.prank(makeAddr("anyone"));
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Listed));
        assertEq(vault.pendingVerifiers(scheme), 0);

        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
    }

    function test_verifierProposalLapses() public {
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + 2 days + 7 days);
        vault.activateVerifier(scheme); // last second of the window
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Listed));

        address late = address(new SecretVerifier());
        vm.prank(owner);
        vault.proposeVerifier(late);
        vm.warp(block.timestamp + 2 days + 7 days + 1);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(late);
        assertEq(uint256(status(late)), uint256(ClaimCodeVault.VerifierStatus.None));
    }

    function test_cancelVerifier() public {
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierCancelled(scheme);
        vm.prank(owner);
        vault.cancelVerifier(scheme);
        assertEq(vault.pendingVerifiers(scheme), 0);

        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.None));

        vm.prank(owner);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.cancelVerifier(scheme);
    }

    /// Proposing again restarts the delay: the earlier date no longer counts.
    function test_proposeVerifier_againRestartsDelay() public {
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + 1 days);
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        assertEq(vault.pendingVerifiers(scheme), block.timestamp + 2 days);
        vm.warp(block.timestamp + 1 days); // the first proposal's date
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        vm.warp(block.timestamp + 1 days);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Listed));
    }

    /// A proposal that lapsed can still be withdrawn, and then proposed afresh.
    function test_cancelVerifier_lapsedProposal() public {
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + 2 days + 7 days + 1);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        assertTrue(vault.pendingVerifiers(scheme) != 0);
        vm.prank(owner);
        vault.cancelVerifier(scheme);
        assertEq(vault.pendingVerifiers(scheme), 0);
        list(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Listed));
    }

    /// The code check applies whatever the verifier's status, at the proposal and at activation.
    function test_verifierNeedsCode_delistedAndFrozen() public {
        address delisted = address(new SecretVerifier());
        address frozen = address(new SecretVerifier());
        list(delisted);
        list(frozen);
        vm.startPrank(owner);
        vault.removeVerifier(delisted);
        vault.freezeVerifier(frozen);
        // Proposed while the code is there, gone by activation.
        vault.proposeVerifier(delisted);
        vault.proposeVerifier(frozen);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        vm.etch(delisted, "");
        vm.etch(frozen, "");
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.activateVerifier(delisted);
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.activateVerifier(frozen);
        // And it cannot be proposed again without code.
        vm.startPrank(owner);
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.proposeVerifier(delisted);
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.proposeVerifier(frozen);
        vm.stopPrank();
        assertEq(uint256(status(delisted)), uint256(ClaimCodeVault.VerifierStatus.Delisted));
        assertEq(uint256(status(frozen)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
    }

    function test_proposeVerifier_listedReverts() public {
        list(scheme);
        vm.startPrank(owner);
        vm.expectRevert(ClaimCodeVault.AlreadyVerifier.selector);
        vault.proposeVerifier(scheme);
        vm.expectRevert(ClaimCodeVault.AlreadyVerifier.selector);
        vault.proposeVerifier(ECDSA_SCHEME);
        vm.stopPrank();
    }

    /// An address without code is refused, at the proposal and again at activation.
    function test_verifierNeedsCode() public {
        vm.startPrank(owner);
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.proposeVerifier(makeAddr("eoa"));
        // No precompile can be listed, including the identity precompile, which echoes its input.
        for (uint160 a = 1; a <= 0x11; ++a) {
            vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
            vault.proposeVerifier(address(a));
        }
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.proposeVerifier(address(0x100));

        vault.proposeVerifier(scheme);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        vm.etch(scheme, "");
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.None));
    }

    /// An account that delegates to other code (EIP-7702) is not a contract: its key can point it
    /// somewhere else at any time. Refused at the proposal and again at activation.
    function test_verifierCannotBeDelegatingAccount() public {
        address account = makeAddr("delegating");
        vm.etch(account, abi.encodePacked(hex"ef0100", scheme));
        vm.prank(owner);
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.proposeVerifier(account);

        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + vault.VERIFIER_DELAY());
        vm.etch(scheme, abi.encodePacked(hex"ef0100", account));
        vm.expectRevert(ClaimCodeVault.NoVerifierCode.selector);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.None));

        // Only that exact form is refused: other 23-byte code is a contract.
        address small = makeAddr("small");
        vm.etch(small, abi.encodePacked(hex"000100", account));
        vm.prank(owner);
        vault.proposeVerifier(small);
        assertGt(vault.pendingVerifiers(small), 0);
    }

    function test_removeVerifier() public {
        list(scheme);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierRemoved(scheme);
        vm.prank(owner);
        vault.removeVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Delisted));

        vm.startPrank(owner);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.removeVerifier(scheme); // already delisted
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.removeVerifier(makeAddr("never listed"));
        vm.stopPrank();
    }

    /// Listing a removed verifier again takes the full delay.
    function test_removeVerifier_needsFreshDelay() public {
        list(scheme);
        vm.startPrank(owner);
        vault.removeVerifier(scheme);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        vault.proposeVerifier(scheme);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        vm.warp(block.timestamp + 1);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Listed));
    }

    /// ECDSA can be taken off the list and put back. Codes already bought keep working throughout.
    function test_ecdsa_removeAndRelist() public {
        (address[] memory codes, bytes32 root,) = buy(2, 50e6);
        vm.prank(owner);
        vault.removeVerifier(ECDSA_SCHEME);
        assertEq(uint256(status(ECDSA_SCHEME)), uint256(ClaimCodeVault.VerifierStatus.Delisted));

        address[] memory more = codesFrom(CODE_PK + 50, 1);
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(ECDSA_SCHEME, keys(more), 50e6);

        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        redeem(r, signRedeem(CODE_PK, r), proofFor(codes, 0));
        vm.prank(buyer);
        assertEq(cancelOne(root, 2), 1);

        // Listing it again waits the full delay, like any other scheme.
        vm.prank(owner);
        vault.proposeVerifier(ECDSA_SCHEME);
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(ECDSA_SCHEME);
        vm.warp(block.timestamp + 1);
        vault.activateVerifier(ECDSA_SCHEME);
        vm.prank(buyer);
        vault.create(ECDSA_SCHEME, keys(more), 50e6);
    }

    function test_ecdsa_cannotBeFrozen() public {
        vm.startPrank(owner);
        vm.expectRevert(ClaimCodeVault.CannotFreeze.selector);
        vault.freezeVerifier(ECDSA_SCHEME);
        vault.removeVerifier(ECDSA_SCHEME);
        vm.expectRevert(ClaimCodeVault.CannotFreeze.selector);
        vault.freezeVerifier(ECDSA_SCHEME);
        vm.stopPrank();
    }

    function test_freeze_fromEveryStatus() public {
        address never = address(new SecretVerifier());
        address listed = address(new SecretVerifier());
        address delisted = address(new SecretVerifier());
        list(listed);
        list(delisted);
        vm.startPrank(owner);
        vault.removeVerifier(delisted);

        address[3] memory all = [never, listed, delisted];
        for (uint256 i; i < 3; ++i) {
            vm.expectEmit(address(vault));
            emit ClaimCodeVault.VerifierFrozen(all[i]);
            vault.freezeVerifier(all[i]);
            assertEq(uint256(status(all[i])), uint256(ClaimCodeVault.VerifierStatus.Frozen));
            vm.expectRevert(ClaimCodeVault.FrozenVerifier.selector);
            vault.freezeVerifier(all[i]);
            vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
            vault.removeVerifier(all[i]);
        }
        // Freezing needs no code at the address.
        vault.freezeVerifier(makeAddr("eoa"));
        vm.stopPrank();
    }

    /// A freeze withdraws a pending proposal, so it stops a verifier that is proposed but not listed.
    function test_freeze_clearsPendingProposal() public {
        vm.startPrank(owner);
        vault.proposeVerifier(scheme);
        vault.freezeVerifier(scheme);
        vm.stopPrank();
        assertEq(vault.pendingVerifiers(scheme), 0);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
    }

    /// The same for a delisted verifier that was on its way back onto the list.
    function test_freeze_clearsPendingProposal_delisted() public {
        list(scheme);
        vm.startPrank(owner);
        vault.removeVerifier(scheme);
        vault.proposeVerifier(scheme);
        vault.freezeVerifier(scheme);
        vm.stopPrank();
        assertEq(vault.pendingVerifiers(scheme), 0);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
    }

    /// Someone activates a proposal ahead of the owner's freeze: the result is the same.
    function test_freeze_afterActivationStillFreezes() public {
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + 2 days);
        vm.prank(makeAddr("front-runner"));
        vault.activateVerifier(scheme);
        vm.prank(owner);
        vault.freezeVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
        assertEq(vault.pendingVerifiers(scheme), 0);
    }

    /// Unfreezing waits the delay and lands on redeem-only. Listing takes a second proposal and delay.
    function test_unfreeze_twoSteps() public {
        list(scheme);
        vm.startPrank(owner);
        vault.freezeVerifier(scheme);
        vault.proposeVerifier(scheme);
        vm.stopPrank();

        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        vm.warp(block.timestamp + 1);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierUnfrozen(scheme);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Delisted));

        // Not listed yet: nothing can be bought, and there is nothing left to activate.
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(scheme, secretKeys(1), 50e6);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);

        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + 2 days);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierAdded(scheme);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Listed));
    }

    /// A verifier frozen before it was ever listed takes the same two steps.
    function test_unfreeze_neverListed() public {
        vm.startPrank(owner);
        vault.freezeVerifier(scheme);
        vault.proposeVerifier(scheme);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Delisted));
    }

    /// Freezing again withdraws a pending unfreeze, before or after its delay has passed, so the
    /// owner needs no other call to keep a verifier frozen.
    function test_freeze_withdrawsPendingUnfreeze() public {
        list(scheme);
        vm.startPrank(owner);
        vault.freezeVerifier(scheme);

        // Not yet matured.
        vault.proposeVerifier(scheme);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.VerifierFrozen(scheme);
        vault.freezeVerifier(scheme);
        assertEq(vault.pendingVerifiers(scheme), 0);

        // Matured: anyone could activate it now, and the freeze still withdraws it.
        vault.proposeVerifier(scheme);
        vm.warp(block.timestamp + 2 days);
        vault.freezeVerifier(scheme);
        vm.stopPrank();
        assertEq(vault.pendingVerifiers(scheme), 0);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);

        // With nothing left to withdraw, freezing a frozen verifier is refused.
        vm.prank(owner);
        vm.expectRevert(ClaimCodeVault.FrozenVerifier.selector);
        vault.freezeVerifier(scheme);
    }

    /// The other order: someone activates the unfreeze first, and the same freeze call still wins.
    function test_freeze_afterUnfreezeActivated() public {
        list(scheme);
        vm.startPrank(owner);
        vault.freezeVerifier(scheme);
        vault.proposeVerifier(scheme);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        vm.prank(makeAddr("front-runner"));
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Delisted));
        vm.prank(owner);
        vault.freezeVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
        assertEq(vault.pendingVerifiers(scheme), 0);
    }

    /// An unfreeze the owner withdraws in time never happens.
    function test_unfreeze_cancelled() public {
        list(scheme);
        vm.startPrank(owner);
        vault.freezeVerifier(scheme);
        vault.proposeVerifier(scheme);
        vault.cancelVerifier(scheme);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ClaimCodeVault.VerifierNotReady.selector);
        vault.activateVerifier(scheme);
        assertEq(uint256(status(scheme)), uint256(ClaimCodeVault.VerifierStatus.Frozen));
    }

    function test_verifierList_onlyOwner() public {
        list(scheme);
        vm.startPrank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, buyer));
        vault.proposeVerifier(scheme);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, buyer));
        vault.cancelVerifier(scheme);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, buyer));
        vault.removeVerifier(scheme);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, buyer));
        vault.freezeVerifier(scheme);
        vm.stopPrank();
    }
}

contract VerifierPurchaseTest is VerifierBase {
    function test_create_unlistedVerifierReverts() public {
        bytes32[] memory keyHashes = secretKeys(2);
        // Never listed.
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(scheme, keyHashes, 50e6);
        // Proposed, not yet active.
        vm.prank(owner);
        vault.proposeVerifier(scheme);
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(scheme, keyHashes, 50e6);
        // Delisted.
        vm.warp(block.timestamp + 2 days);
        vault.activateVerifier(scheme);
        vm.prank(owner);
        vault.removeVerifier(scheme);
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(scheme, keyHashes, 50e6);
        // Frozen.
        vm.prank(owner);
        vault.freezeVerifier(scheme);
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(scheme, keyHashes, 50e6);
    }

    function test_create_underVerifier() public {
        list(scheme);
        bytes32[] memory keyHashes = secretKeys(3);
        bytes32 root = Merkle.root(scheme, keyHashes);
        bytes32 id = vault.batchId(buyer, root);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.Created(id, buyer, scheme, 50e6, 3, root);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.Issued(keyHashes[0], id, 0);
        vm.prank(buyer);
        assertEq(vault.create(scheme, keyHashes, 50e6), id);
        assertEq(vault.rootOf(scheme, keyHashes), root);
    }

    /// Every code of a purchase is announced with its own key and position.
    function test_create_issuesEveryCode() public {
        address[] memory codes = codesFrom(CODE_PK, 4);
        bytes32[] memory keyHashes = keys(codes);
        bytes32 id = vault.batchId(buyer, rootFor(codes));
        for (uint256 i; i < 4; ++i) {
            vm.expectEmit(address(vault));
            emit ClaimCodeVault.Issued(keyHashes[i], id, i);
        }
        vm.prank(buyer);
        vault.create(ECDSA_SCHEME, keyHashes, 50e6);
    }

    /// The same keys under two schemes are different codes in different purchases.
    function test_create_sameKeysTwoSchemes() public {
        list(scheme);
        bytes32[] memory keyHashes = secretKeys(2);
        vm.startPrank(buyer);
        bytes32 a = vault.create(scheme, keyHashes, 50e6);
        bytes32 b = vault.create(ECDSA_SCHEME, keyHashes, 50e6);
        vm.stopPrank();
        assertTrue(a != b);
        assertTrue(vault.rootOf(scheme, keyHashes) != vault.rootOf(ECDSA_SCHEME, keyHashes));
    }

    /// A fixed vector, also asserted by the site's tests: the key of an ECDSA code is the hash of
    /// its address's 20 bytes, not of the address padded to a word.
    function test_vector_ecdsaKeyHashAndRoot() public view {
        address a = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
        address b = 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC;
        address c = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
        bytes32 keyA = 0x00314e565e0574cb412563df634608d76f5c59d9f817e85966100ec1d48005c0;
        assertEq(vault.keyHashOf(abi.encodePacked(a)), keyA);
        assertEq(keyOf(a), keyA);
        assertTrue(vault.keyHashOf(abi.encode(a)) != keyA);

        bytes32[] memory single = new bytes32[](1);
        single[0] = keyA;
        bytes32 leaf0 = 0x9ed598cc26f6e9e20bb82562e65f83970a07a1170b254329e583b8d78eb81e52;
        assertEq(vault.leafOf(0, ECDSA_SCHEME, keyA), leaf0);
        assertEq(vault.rootOf(ECDSA_SCHEME, single), leaf0);

        bytes32[] memory three = new bytes32[](3);
        three[0] = keyA;
        three[1] = keyOf(b);
        three[2] = keyOf(c);
        assertEq(three[1], 0x8a3552d60a98e0ade765adddad0a2e420ca9b1eef5f326ba7ab860bb4ea72c94);
        assertEq(three[2], 0x1ebaa930b8e9130423c183bf38b0564b0103180b7dad301013b18e59880541ae);
        assertEq(vault.rootOf(ECDSA_SCHEME, three), 0x8b62c91902f593a6198d00bc80a2b38959e14b08b5fc2e6d0d884b2354931743);
    }
}

contract VerifierRedeemTest is VerifierBase {
    bytes32 root;
    bytes32 id;
    uint256 constant N = 5;

    function setUp() public override {
        super.setUp();
        list(scheme);
        (root, id) = buyUnder(scheme, N, 50e6);
    }

    function test_redeem_throughVerifier() public {
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 2, one("namepass", 100 days));
        bytes memory sig = secretSig(2, r);
        uint256 before = usdc.balanceOf(buyer);
        vm.expectEmit(address(vault));
        emit ClaimCodeVault.Redeemed(id, keccak256(secretKey(2)), 2, r.renewals, 100 days, 50e6 - 100 days);
        redeemUnder(scheme, N, r, sig);
        assertEq(renewer.renewed("namepass"), 100 days);
        assertEq(usdc.balanceOf(buyer) - before, 50e6 - 100 days);
        assertEq(used(id), 1 << 2);

        vm.expectRevert(ClaimCodeVault.CodeUsed.selector);
        redeemUnder(scheme, N, r, sig);
    }

    function test_redeem_verifierRejects() public {
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 2, one("namepass", 100 days));
        // Another code's secret.
        bytes memory wrongSecret = secretSig(3, r);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        redeemUnder(scheme, N, r, wrongSecret);
        // The right secret over another redemption.
        ClaimCodeVault.Redeem memory other = redeemMsg(root, 2, one("attacker", 100 days));
        bytes memory otherSig = secretSig(2, other);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        redeemUnder(scheme, N, r, otherSig);
        // Nothing at all.
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        redeemUnder(scheme, N, r, "");
        assertEq(used(id), 0);
    }

    /// A code answers only to the scheme it was bought with, even when another listed verifier
    /// would accept anything.
    function test_redeem_wrongSchemeForLeafReverts() public {
        address yes = address(new YesVerifier());
        list(yes);
        (address[] memory codes, bytes32 ecdsaRoot,) = buy(3, 50e6);

        // An ECDSA code named under the accept-all verifier.
        ClaimCodeVault.Redeem memory r = redeemMsg(ecdsaRoot, 1, one("namepass", 100 days));
        bytes memory key = abi.encodePacked(codes[1]);
        bytes32[] memory proof = proofFor(codes, 1);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, yes, key, "", proof);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, scheme, key, "", proof);

        // A verifier code named under ECDSA, or under the accept-all verifier.
        r = redeemMsg(root, 2, one("namepass", 100 days));
        bytes memory sig = secretSig(2, r);
        bytes32[] memory secretProof = Merkle.proof(scheme, secretKeys(N), 2);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, ECDSA_SCHEME, secretKey(2), sig, secretProof);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, yes, secretKey(2), sig, secretProof);
    }

    function test_redeem_wrongKeyForLeafReverts() public {
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 2, one("namepass", 100 days));
        bytes memory sig = secretSig(3, r);
        bytes32[] memory proof = Merkle.proof(scheme, secretKeys(N), 2);
        // Code 3's key and a matching signature, at position 2.
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, scheme, secretKey(3), sig, proof);
    }

    /// Taking a verifier off the list changes nothing for codes already bought with it.
    function test_redeem_afterDelisting() public {
        vm.prank(owner);
        vault.removeVerifier(scheme);
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        redeemUnder(scheme, N, r, secretSig(0, r));
        assertEq(used(id), 1);
    }

    function test_freeze_blocksRedeemNotCancel() public {
        vm.prank(owner);
        vault.freezeVerifier(scheme);

        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        bytes memory sig = secretSig(0, r);
        vm.expectRevert(ClaimCodeVault.FrozenVerifier.selector);
        redeemUnder(scheme, N, r, sig);
        assertEq(used(id), 0);

        // The buyer takes every code back.
        uint256 before = usdc.balanceOf(buyer);
        vm.prank(buyer);
        assertEq(cancelOne(root, type(uint256).max), N);
        assertEq(usdc.balanceOf(buyer) - before, 50e6 * N);
    }

    /// A frozen verifier is not even called: the position is checked first, then the freeze.
    function test_freeze_wrongProofStillBadSignature() public {
        vm.prank(owner);
        vault.freezeVerifier(scheme);
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        bytes memory sig = secretSig(0, r);
        bytes32[] memory proof = Merkle.proof(scheme, secretKeys(N), 1);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, scheme, secretKey(0), sig, proof);
    }

    /// Freezing one scheme leaves every other scheme's codes alone.
    function test_freeze_otherSchemesUnaffected() public {
        (address[] memory codes, bytes32 ecdsaRoot,) = buy(2, 50e6);
        vm.prank(owner);
        vault.freezeVerifier(scheme);
        ClaimCodeVault.Redeem memory r = redeemMsg(ecdsaRoot, 0, one("namepass", 100 days));
        redeem(r, signRedeem(CODE_PK, r), proofFor(codes, 0));
    }

    function test_unfreeze_restoresRedeemOnly() public {
        vm.startPrank(owner);
        vault.freezeVerifier(scheme);
        vault.proposeVerifier(scheme);
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        vault.activateVerifier(scheme);

        ClaimCodeVault.Redeem memory r = redeemMsg(root, 4, one("namepass", 100 days));
        redeemUnder(scheme, N, r, secretSig(4, r));
        assertEq(used(id), 1 << 4);
        vm.prank(buyer);
        vm.expectRevert(ClaimCodeVault.NotVerifier.selector);
        vault.create(scheme, secretKeys(1), 50e6);
    }

    /// The owner's list can never stop an ECDSA code: not by removing ECDSA, and it cannot be frozen.
    function test_ecdsaRedeem_ignoresTheList() public {
        (address[] memory codes, bytes32 ecdsaRoot,) = buy(1, 50e6);
        vm.prank(owner);
        vault.removeVerifier(ECDSA_SCHEME);
        ClaimCodeVault.Redeem memory r = redeemMsg(ecdsaRoot, 0, one("namepass", 100 days));
        redeem(r, signRedeem(CODE_PK, r), proofFor(codes, 0));
    }
}

contract EcdsaShapeTest is VaultBase {
    address[] codes;
    bytes32 root;
    bytes32 id;

    function setUp() public override {
        super.setUp();
        (codes, root, id) = buy(3, 50e6);
    }

    function _expectBad(ClaimCodeVault.Redeem memory r, bytes memory key, bytes memory sig) internal {
        bytes32[] memory proof = proofFor(codes, r.index);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, ECDSA_SCHEME, key, sig, proof);
    }

    /// Every malformed signature fails the same way, never with a library error.
    function test_ecdsa_malformedSignatures() public {
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 1, one("namepass", 100 days));
        bytes memory key = abi.encodePacked(codes[1]);
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(CODE_PK + 1, this.digestOf(r));

        _expectBad(r, key, "");
        _expectBad(r, key, abi.encodePacked(rr, s)); // 64 bytes
        _expectBad(r, key, abi.encodePacked(rr, s, v, uint8(0))); // 66 bytes
        _expectBad(r, key, abi.encodePacked(rr, s, uint8(v - 27))); // v as 0 or 1
        _expectBad(r, key, abi.encodePacked(bytes32(0), s, v)); // r = 0
        // The other valid encoding of the same signature (high s).
        bytes32 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 highS = bytes32(uint256(n) - uint256(s));
        _expectBad(r, key, abi.encodePacked(rr, highS, uint8(v == 27 ? 28 : 27)));
        assertEq(used(id), 0);

        // The well-formed one works.
        vault.redeem(r, ECDSA_SCHEME, key, abi.encodePacked(rr, s, v), proofFor(codes, 1));
        assertEq(used(id), 1 << 1);
    }

    /// The key must be the 20 address bytes that the purchase committed to.
    function test_ecdsa_keyMustBeTwentyBytes() public {
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 1, one("namepass", 100 days));
        bytes memory sig = signRedeem(CODE_PK + 1, r);
        _expectBad(r, abi.encode(codes[1]), sig); // padded to a word: another leaf
        _expectBad(r, abi.encodePacked(codes[1], uint8(0)), sig);
        _expectBad(r, "", sig);
    }

    /// A purchase made from padded addresses holds codes no signature can spend. The buyer still
    /// cancels them for their full value.
    function test_ecdsa_paddedKeyPurchaseOnlyCancels() public {
        address code = vm.addr(CODE_PK + 500);
        bytes32[] memory keyHashes = new bytes32[](1);
        keyHashes[0] = keccak256(abi.encode(code));
        bytes32 paddedRoot = Merkle.root(ECDSA_SCHEME, keyHashes);
        vm.prank(buyer);
        vault.create(ECDSA_SCHEME, keyHashes, 50e6);

        ClaimCodeVault.Redeem memory r = redeemMsg(paddedRoot, 0, one("namepass", 100 days));
        bytes memory sig = signRedeem(CODE_PK + 500, r);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, ECDSA_SCHEME, abi.encode(code), sig, new bytes32[](0));
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, ECDSA_SCHEME, abi.encodePacked(code), sig, new bytes32[](0));

        uint256 before = usdc.balanceOf(buyer);
        vm.prank(buyer);
        assertEq(cancelOne(paddedRoot, 1), 1);
        assertEq(usdc.balanceOf(buyer) - before, 50e6);
    }

    /// A key that is the address followed by anything is not that address's key, even when the
    /// purchase committed to those exact bytes and the address signs.
    function test_ecdsa_longerKeyNeverRedeems() public {
        address code = vm.addr(CODE_PK + 600);
        bytes memory longKey = abi.encodePacked(code, uint8(0));
        bytes32[] memory keyHashes = new bytes32[](1);
        keyHashes[0] = keccak256(longKey);
        bytes32 longRoot = Merkle.root(ECDSA_SCHEME, keyHashes);
        vm.prank(buyer);
        vault.create(ECDSA_SCHEME, keyHashes, 50e6);

        ClaimCodeVault.Redeem memory r = redeemMsg(longRoot, 0, one("namepass", 100 days));
        bytes memory sig = signRedeem(CODE_PK + 600, r);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, ECDSA_SCHEME, longKey, sig, new bytes32[](0));
        vm.prank(buyer);
        assertEq(cancelOne(longRoot, 1), 1);
    }

    /// The zero address is never a signer.
    function test_ecdsa_zeroAddressKeyNeverRedeems() public {
        bytes32[] memory keyHashes = new bytes32[](1);
        keyHashes[0] = keccak256(abi.encodePacked(address(0)));
        bytes32 zeroRoot = Merkle.root(ECDSA_SCHEME, keyHashes);
        vm.prank(buyer);
        vault.create(ECDSA_SCHEME, keyHashes, 50e6);
        ClaimCodeVault.Redeem memory r = redeemMsg(zeroRoot, 0, one("namepass", 100 days));
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, ECDSA_SCHEME, abi.encodePacked(address(0)), new bytes(65), new bytes32[](0));
    }
}

contract HostileVerifierTest is VerifierBase {
    using stdStorage for StdStorage;

    /// Whatever a listed verifier does other than return the one valid word, the code stays unused.
    function test_hostileVerifiers_neverValidate() public {
        for (uint256 m; m <= uint256(type(HostileVerifier.Mode).max); ++m) {
            address hostile = address(new HostileVerifier(HostileVerifier.Mode(m)));
            list(hostile);
            (bytes32 root, bytes32 id) = buyUnder(hostile, 2, 50e6);
            ClaimCodeVault.Redeem memory r = redeemMsg(root, 1, one("namepass", 100 days));
            bytes memory key = secretKey(1);
            bytes memory sig = secretSig(1, r);
            bytes32[] memory proof = Merkle.proof(hostile, secretKeys(2), 1);

            vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
            vault.redeem{gas: 3_000_000}(r, hostile, key, sig, proof);
            assertEq(used(id), 0, "code stays unused");

            // The buyer is never stuck with it.
            vm.prank(buyer);
            assertEq(cancelOne(root, type(uint256).max), 2);
        }
    }

    /// A short answer is refused even when the bytes it leaves untouched happen to be zero, as they
    /// are for a verifier whose address ends in zeros.
    function test_shortAnswer_atZeroTailAddress() public {
        address short = address(uint160(0xAAAA) << 144);
        vm.etch(short, address(new HostileVerifier(HostileVerifier.Mode.Magic14Bytes)).code);
        list(short);
        (bytes32 root, bytes32 id) = buyUnder(short, 1, 50e6);
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        bytes memory key = secretKey(0);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, short, key, "", new bytes32[](0));
        assertEq(used(id), 0);
    }

    /// No precompile can be listed. Even if one were, none of them answers validly.
    function test_precompiles_neverValidate() public {
        _listPrecompiles();
        for (uint160 a = 1; a <= 0x11; ++a) {
            _expectPrecompileRejects(address(a));
        }
        _expectPrecompileRejects(address(0x100));
    }

    function _listPrecompiles() internal {
        for (uint160 a = 1; a <= 0x11; ++a) {
            _forceListed(address(a));
        }
        _forceListed(address(0x100));
    }

    function _forceListed(address verifier) internal {
        stdstore.target(address(vault)).sig("verifierStatus(address)").with_key(verifier)
            .checked_write(uint256(ClaimCodeVault.VerifierStatus.Listed));
        assertEq(uint256(status(verifier)), uint256(ClaimCodeVault.VerifierStatus.Listed));
    }

    function _expectPrecompileRejects(address precompile) internal {
        (bytes32 root, bytes32 id) = buyUnder(precompile, 1, 50e6);
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        bytes memory key = secretKey(0);
        bytes memory sig = secretSig(0, r);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem{gas: 3_000_000}(r, precompile, key, sig, new bytes32[](0));
        assertEq(used(id), 0);
    }

    /// The exact valid answer is accepted, which shows the cases above fail for their own reasons.
    function test_wellFormedAnswer_validates() public {
        address yes = address(new YesVerifier());
        list(yes);
        (bytes32 root, bytes32 id) = buyUnder(yes, 2, 50e6);
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 1, one("namepass", 100 days));
        vault.redeem(r, yes, secretKey(1), "", Merkle.proof(yes, secretKeys(2), 1));
        assertEq(used(id), 1 << 1);
    }

    /// A verifier whose code is gone answers nothing, which is not a valid answer.
    function test_verifierWithoutCode_neverValidates() public {
        address yes = address(new YesVerifier());
        list(yes);
        (bytes32 root, bytes32 id) = buyUnder(yes, 1, 50e6);
        vm.etch(yes, "");
        ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
        bytes memory key = secretKey(0);
        vm.expectRevert(ClaimCodeVault.BadCodeSignature.selector);
        vault.redeem(r, yes, key, "", new bytes32[](0));
        assertEq(used(id), 0);
    }

    /// A verifier that returns a very large answer costs the vault no more than a small one.
    function test_hugeReturn_isNotCopied() public {
        address huge = address(new HostileVerifier(HostileVerifier.Mode.HugeReturn));
        address small = address(new HostileVerifier(HostileVerifier.Mode.Magic33Bytes));
        list(huge);
        list(small);
        uint256[2] memory gasUsed;
        address[2] memory both = [huge, small];
        for (uint256 i; i < 2; ++i) {
            (bytes32 root,) = buyUnder(both[i], 1, 50e6);
            ClaimCodeVault.Redeem memory r = redeemMsg(root, 0, one("namepass", 100 days));
            bytes memory key = secretKey(0);
            bytes memory sig = secretSig(0, r);
            uint256 g = gasleft();
            try vault.redeem(r, both[i], key, sig, new bytes32[](0)) {
                revert("should not redeem");
            } catch {}
            gasUsed[i] = g - gasleft();
        }
        // The difference is what the verifier itself spent building its answer, about 520,000 gas
        // for 500,000 bytes. Copying it would cost the vault that much again.
        assertLt(gasUsed[0] - gasUsed[1], 600_000);
    }
}

contract PermitTest is VaultBase {
    function test_permit_failedPermitIsIgnored() public {
        address[] memory codes = codesFrom(CODE_PK, 2);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory wrong = signPermitAs(0xBAD, buyer, (50e6 + FEE) * 2, deadline);

        // With an allowance already in place the purchase goes through.
        vm.prank(buyer);
        vault.createWithPermit(ECDSA_SCHEME, keys(codes), 50e6, deadline, wrong);
        assertEq(usdc.balanceOf(address(vault)), (50e6 + FEE) * 2);

        // Without one it fails on the transfer.
        vm.prank(buyer);
        usdc.approve(address(vault), 0);
        address[] memory more = codesFrom(CODE_PK + 10, 2);
        vm.prank(buyer);
        vm.expectRevert();
        vault.createWithPermit(ECDSA_SCHEME, keys(more), 50e6, deadline, wrong);
        vm.prank(buyer);
        vm.expectRevert();
        vault.createWithPermit(ECDSA_SCHEME, keys(more), 50e6, deadline, "");
    }

    function test_permit_expiredIsIgnored() public {
        vm.prank(buyer);
        usdc.approve(address(vault), 0);
        address[] memory codes = codesFrom(CODE_PK, 1);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = signPermit(50e6 + FEE, deadline);
        vm.warp(deadline + 1);
        vm.prank(buyer);
        vm.expectRevert();
        vault.createWithPermit(ECDSA_SCHEME, keys(codes), 50e6, deadline, sig);
    }

    /// A permit for a different total than the purchase is not the buyer's permit.
    function test_permit_wrongValueIsIgnored() public {
        vm.prank(buyer);
        usdc.approve(address(vault), 0);
        address[] memory codes = codesFrom(CODE_PK, 2);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = signPermit(50e6 + FEE, deadline); // one code's worth, for two codes
        vm.prank(buyer);
        vm.expectRevert();
        vault.createWithPermit(ECDSA_SCHEME, keys(codes), 50e6, deadline, sig);
    }

    /// A contract account buys with a permit its owner key signed.
    function test_permit_contractAccountBuyer() public {
        uint256 ownerPk = 0xA11CE;
        SmartBuyer account = new SmartBuyer(vm.addr(ownerPk));
        usdc.mint(address(account), 1000e6);
        address[] memory codes = codesFrom(CODE_PK, 3);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = signPermitAs(ownerPk, address(account), (50e6 + FEE) * 3, deadline);

        bytes32 id = account.buy(vault, ECDSA_SCHEME, keys(codes), 50e6, deadline, sig);
        assertEq(id, vault.batchId(address(account), rootFor(codes)));
        (, uint8 count,) = vault.batches(id);
        assertEq(count, 3);
        assertEq(usdc.balanceOf(address(vault)), (50e6 + FEE) * 3);
    }

    /// On a token without the bytes permit, the permit is skipped and an allowance still works.
    function test_permit_tokenWithoutBytesPermit() public {
        LegacyPermitUSDC legacy = new LegacyPermitUSDC();
        address[] memory renewers = new address[](1);
        renewers[0] = address(new MockRenewer(IERC20(address(legacy)), 1));
        ClaimCodeVault v = new ClaimCodeVault(IERC20(address(legacy)), renewers, REFERRER, 500e6, owner, fees);
        legacy.mint(buyer, 1000e6);
        address[] memory codes = codesFrom(CODE_PK, 1);
        uint256 deadline = block.timestamp + 1 hours;

        vm.prank(buyer);
        vm.expectRevert();
        v.createWithPermit(ECDSA_SCHEME, keys(codes), 50e6, deadline, new bytes(65));

        vm.startPrank(buyer);
        legacy.approve(address(v), type(uint256).max);
        v.createWithPermit(ECDSA_SCHEME, keys(codes), 50e6, deadline, new bytes(65));
        vm.stopPrank();
        assertEq(legacy.balanceOf(address(v)), 50e6 + FEE);
    }
}

contract DeployProbe is Deploy {
    function takesBytesPermit(address token) external returns (bool) {
        return _takesBytesPermit(token);
    }

    function maxCodeAmount() external view returns (uint96) {
        return _maxCodeAmount();
    }

    function referrerFor(address feeRecipient) external view returns (bytes32) {
        return _referrer(feeRecipient);
    }
}

/// The deploy script's checks: that the token takes a permit signature as bytes, and that a setting
/// it cannot read stops the deploy.
contract DeployProbeTest is VaultBase {
    function test_deployProbe() public {
        DeployProbe probe = new DeployProbe();
        assertTrue(probe.takesBytesPermit(address(usdc)));
        assertFalse(probe.takesBytesPermit(address(new LegacyPermitUSDC())));
    }

    /// A token that lacks the functions the check reads has no bytes permit: the answer is no, not
    /// a failed deploy.
    function test_deployProbe_tokenWithoutPermitFunctions() public {
        DeployProbe probe = new DeployProbe();
        assertFalse(probe.takesBytesPermit(address(renewer)));
        assertFalse(probe.takesBytesPermit(makeAddr("no code")));
    }

    /// One test, in order: the settings are process-wide, so no other test may touch them.
    function test_deploySettings() public {
        DeployProbe probe = new DeployProbe();
        address fees_ = 0x1111111111111111111111111111111111111111;
        if (!vm.envExists("MAX_CODE_AMOUNT")) assertEq(probe.maxCodeAmount(), 500e6);
        if (!vm.envExists("REFERRER")) assertEq(probe.referrerFor(fees_), bytes32(uint256(uint160(fees_))));

        vm.setEnv("MAX_CODE_AMOUNT", "1000000000");
        assertEq(probe.maxCodeAmount(), 1000e6);
        string[5] memory badAmounts = ["1_000_000_000", "1000 USDC", "1000.5", "$1000", ""];
        for (uint256 i; i < badAmounts.length; ++i) {
            vm.setEnv("MAX_CODE_AMOUNT", badAmounts[i]);
            vm.expectRevert();
            probe.maxCodeAmount();
        }
        // Readable, but no purchase could use it.
        vm.setEnv("MAX_CODE_AMOUNT", "999999");
        vm.expectRevert(bytes("MAX_CODE_AMOUNT is in USDC units: 500 USDC is 500000000"));
        probe.maxCodeAmount();
        vm.setEnv("MAX_CODE_AMOUNT", "281474976710656");
        vm.expectRevert(bytes("MAX_CODE_AMOUNT is in USDC units: 500 USDC is 500000000"));
        probe.maxCodeAmount();

        vm.setEnv("REFERRER", "0x0000000000000000000000002222222222222222222222222222222222222222");
        assertEq(probe.referrerFor(fees_), bytes32(uint256(uint160(0x2222222222222222222222222222222222222222))));
        // A bare address is not 32 bytes: the deploy stops, it does not fall back to the default.
        string[3] memory badReferrers = ["0x2222222222222222222222222222222222222222", "namepass", ""];
        for (uint256 i; i < badReferrers.length; ++i) {
            vm.setEnv("REFERRER", badReferrers[i]);
            vm.expectRevert();
            probe.referrerFor(fees_);
        }
    }
}
