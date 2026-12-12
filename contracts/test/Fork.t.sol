// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ClaimCodeVault} from "../src/ClaimCodeVault.sol";
import {Merkle} from "./utils/Merkle.sol";

interface IPermitToken {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address owner) external view returns (uint256);
}

interface IRenewerView {
    function isRenewable(string calldata label) external view returns (bool);
    function getRenewPrice(string calldata label, uint64 duration, address token) external view returns (uint256);
}

/// Real renewals against ENS v2 on a fork of mainnet or Sepolia.
/// Run with: MAINNET_RPC_URL=... forge test --match-contract Fork
///       or: FORK_RPC_URL=<sepolia rpc> forge test --match-contract Fork
/// FORK_LABELS is a comma-separated list of names to renew with one code (default: namepass).
contract ForkTest is Test {
    // Mainnet by default; switched to Sepolia's contracts when the fork is Sepolia.
    IERC20 USDC = IERC20(0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48);
    address ETH_REGISTRAR = 0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81;
    address ETH_RENEWER_V1 = 0x56c447F308F463A01121C41E72b0E7e7557fCb68;

    ClaimCodeVault vault;
    address buyer = makeAddr("buyer");
    /// One purchase of three codes; the middle one is redeemed, so its proof has real siblings.
    uint256 constant CODE_PK = 0xC0DE;
    uint256 constant INDEX = 1;
    bytes32[] keyHashes;
    bytes32 root;
    bytes32 id;
    string[] labels;

    function setUp() public {
        string memory rpc = vm.envOr("FORK_RPC_URL", vm.envOr("MAINNET_RPC_URL", string("")));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        if (block.chainid == 11155111) {
            USDC = IERC20(0x240b0316Df57887DBBE58b586508b19e633a14aa);
            ETH_REGISTRAR = 0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3;
            ETH_RENEWER_V1 = 0xf2ece44980778966b8a0FccB3A9E339440f6e045;
        }
        string[] memory fallbackLabels = new string[](1);
        fallbackLabels[0] = "namepass";
        labels = vm.envOr("FORK_LABELS", ",", fallbackLabels);

        address[] memory renewers = new address[](2);
        renewers[0] = ETH_REGISTRAR;
        renewers[1] = ETH_RENEWER_V1;
        vault = new ClaimCodeVault(USDC, renewers, bytes32("namepass"), 500e6, address(this), makeAddr("fees"));

        deal(address(USDC), buyer, 2000e6);
        for (uint256 i; i < 3; ++i) {
            keyHashes.push(keccak256(abi.encodePacked(vm.addr(CODE_PK + i))));
        }
        root = Merkle.root(address(0), keyHashes);
        vm.startPrank(buyer);
        USDC.approve(address(vault), type(uint256).max);
        id = vault.create(address(0), keyHashes, 500e6);
        vm.stopPrank();
    }

    function test_fork_redeemRealRenewals() public {
        uint64 duration = 365 days;
        uint256 n = labels.length;
        // Names on the registrar first, then names on the v1 renewer, so each renewer is one run.
        ClaimCodeVault.Renewal[] memory list = new ClaimCodeVault.Renewal[](n);
        uint256 total;
        uint256 at;
        for (uint256 pass; pass < 2; ++pass) {
            address renewer = pass == 0 ? ETH_REGISTRAR : ETH_RENEWER_V1;
            for (uint256 i; i < n; ++i) {
                bool onRegistrar = IRenewerView(ETH_REGISTRAR).isRenewable(labels[i]);
                if (onRegistrar != (pass == 0)) continue;
                assertTrue(IRenewerView(renewer).isRenewable(labels[i]), "label not renewable");
                list[at++] = ClaimCodeVault.Renewal(renewer, labels[i], duration);
                total += IRenewerView(renewer).getRenewPrice(labels[i], duration, address(USDC));
            }
        }
        assertEq(at, n);
        assertLe(total, 500e6);

        ClaimCodeVault.Redeem memory r = ClaimCodeVault.Redeem({
            buyer: buyer,
            root: root,
            index: INDEX,
            renewals: list,
            maxAmount: total,
            relayer: address(0),
            deadline: block.timestamp + 1 hours
        });
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(CODE_PK + INDEX, this.digestOf(r));

        uint256 buyerBefore = USDC.balanceOf(buyer);
        vm.prank(makeAddr("recipient"));
        vault.redeem(
            r,
            address(0),
            abi.encodePacked(vm.addr(CODE_PK + INDEX)),
            abi.encodePacked(rr, s, v),
            Merkle.proof(address(0), keyHashes, INDEX)
        );

        (,, uint200 used) = vault.batches(id);
        assertEq(used, 1 << INDEX);
        // Exactly the quoted total went to ENS; the rest returned to the buyer; fees stay.
        assertEq(USDC.balanceOf(buyer) - buyerBefore, 500e6 - total);
        // The other two codes and the three fees stay in the vault.
        assertEq(USDC.balanceOf(address(vault)), 1000e6 + 3 * vault.PROTOCOL_FEE());
        assertEq(USDC.allowance(address(vault), ETH_REGISTRAR), 0);
        assertEq(USDC.allowance(address(vault), ETH_RENEWER_V1), 0);
        emit log_named_uint("names", n);
        emit log_named_uint("1 year total (USDC units)", total);
    }

    /// Real USDC takes the permit's signature as bytes. Mainnet only: the Sepolia test token has
    /// only the `v, r, s` form.
    function test_fork_bytesPermit() public {
        if (block.chainid != 1) vm.skip(true);
        (address holder, uint256 pk) = makeAddrAndKey("permit buyer");
        deal(address(USDC), holder, 1000e6);
        bytes32[] memory one = new bytes32[](1);
        one[0] = keccak256(abi.encodePacked(vm.addr(CODE_PK + 50)));
        uint256 total = 100e6 + vault.PROTOCOL_FEE();
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                holder,
                address(vault),
                total,
                IPermitToken(address(USDC)).nonces(holder),
                deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(
            pk, keccak256(abi.encodePacked("\x19\x01", IPermitToken(address(USDC)).DOMAIN_SEPARATOR(), structHash))
        );
        assertEq(USDC.allowance(holder, address(vault)), 0);
        vm.prank(holder);
        vault.createWithPermit(address(0), one, 100e6, deadline, abi.encodePacked(r, s, v));
        assertEq(USDC.balanceOf(holder), 1000e6 - total);
        assertEq(USDC.allowance(holder, address(vault)), 0);
    }

    function digestOf(ClaimCodeVault.Redeem calldata r) external view returns (bytes32) {
        return vault.hashRedeem(r);
    }
}
