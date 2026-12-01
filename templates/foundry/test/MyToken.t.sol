// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MyToken} from "../src/MyToken.sol";

contract MyTokenTest is Test {
    MyToken token;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function setUp() public {
        token = new MyToken("My Token", "MTK", 1_000_000 ether, owner);
    }

    function test_initialSupplyGoesToOwner() public view {
        assertEq(token.totalSupply(), 1_000_000 ether);
        assertEq(token.balanceOf(owner), 1_000_000 ether);
        assertEq(token.owner(), owner);
    }

    function test_transfer() public {
        vm.prank(owner);
        assertTrue(token.transfer(alice, 10 ether));
        assertEq(token.balanceOf(alice), 10 ether);
    }

    function test_onlyOwnerMints() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        token.mint(alice, 1 ether);
        vm.prank(owner);
        token.mint(alice, 1 ether);
        assertEq(token.balanceOf(alice), 1 ether);
    }

    function test_burn() public {
        vm.prank(owner);
        token.burn(1 ether);
        assertEq(token.totalSupply(), 1_000_000 ether - 1 ether);
    }

    function testFuzz_transfer(uint96 amount) public {
        vm.assume(amount <= 1_000_000 ether);
        vm.prank(owner);
        assertTrue(token.transfer(alice, amount));
        assertEq(token.balanceOf(alice), amount);
    }
}
