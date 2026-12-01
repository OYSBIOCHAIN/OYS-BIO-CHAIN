// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioTestAsset} from "oysbio/testnet/OysBioTestAsset.sol";

/// Test stand-ins for well-known coins on the testnet (tUSDC, tUSDT, tETH, tBNB, tSOL, tBTC).
contract TestAssetTest is Test {
    function test_decimalsPictureAndCappedPublicMint() public {
        vm.chainId(69798);
        OysBioTestAsset t = new OysBioTestAsset("OysBio Test USDC", "tUSDC", 6, 100_000e6, "data:application/json,{}");
        assertEq(t.decimals(), 6);
        assertEq(t.contractURI(), "data:application/json,{}");
        address alice = makeAddr("alice");
        vm.prank(alice);
        t.mint(alice, 1_000e6);
        assertEq(t.balanceOf(alice), 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(OysBioTestAsset.MintTooLarge.selector, 100_000e6 + 1, 100_000e6));
        t.mint(alice, 100_000e6 + 1);
    }

    function test_cannotBeDeployedOnMainnet() public {
        vm.chainId(69797);
        vm.expectRevert(OysBioTestAsset.MainnetNotAllowed.selector);
        new OysBioTestAsset("OysBio Test USDC", "tUSDC", 6, 1, "");
    }
}
