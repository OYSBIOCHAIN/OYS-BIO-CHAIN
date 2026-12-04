// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioFeeVault} from "oysbio/OysBioFeeVault.sol";
import {ERC20} from "oz54/token/ERC20/ERC20.sol";

contract VaultToken is ERC20 {
    constructor() ERC20("Vault token", "VTK") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }
}

/// Refuses every coin.
contract Refuser {
    receive() external payable {
        revert("no");
    }
}

/// An owner contract that tries to withdraw again from inside the payment it receives.
contract GreedyOwner {
    OysBioFeeVault public vault;
    uint256 public calls;

    function set(OysBioFeeVault v) external {
        vault = v;
    }

    function accept() external {
        vault.acceptOwnership();
    }

    function take(uint256 amount) external {
        vault.withdraw(payable(address(this)), amount);
    }

    receive() external payable {
        calls++;
        if (calls < 5 && address(vault).balance > 0) vault.withdraw(payable(address(this)), address(vault).balance);
    }
}

contract FeeVaultTest is Test {
    OysBioFeeVault vault;
    address owner = makeAddr("owner");
    address stranger = makeAddr("stranger");
    address payable treasury = payable(makeAddr("treasury"));

    event Received(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event TokenWithdrawn(address indexed token, address indexed to, uint256 amount);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    function setUp() public {
        vault = new OysBioFeeVault(owner);
    }

    /// The node credits gas fees as a plain balance change (no call): vm.deal stands in for it.
    function _creditFees(uint256 amount) internal {
        vm.deal(address(vault), address(vault).balance + amount);
    }

    function test_constructor() public {
        assertEq(vault.owner(), owner);
        assertEq(vault.pendingOwner(), address(0));
        assertEq(vault.VERSION(), "1.0.0");
        vm.expectRevert(OysBioFeeVault.ZeroAddress.selector);
        new OysBioFeeVault(address(0));
    }

    function test_feesArriveWithoutCode() public {
        _creditFees(3 ether);
        assertEq(vault.balance(), 3 ether);
        assertEq(address(vault).balance, 3 ether);
    }

    function test_receiveWithCall() public {
        vm.deal(stranger, 1 ether);
        vm.expectEmit(true, false, false, true, address(vault));
        emit Received(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(vault.balance(), 1 ether);
    }

    function test_onlyOwnerWithdraws() public {
        _creditFees(5 ether);
        vm.prank(stranger);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdraw(payable(stranger), 1);
        vm.prank(stranger);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdrawAll(payable(stranger));
        VaultToken t = new VaultToken();
        vm.prank(stranger);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdrawToken(t, stranger, 0);
        vm.prank(stranger);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.transferOwnership(stranger);
        assertEq(vault.balance(), 5 ether);
    }

    function test_withdraw() public {
        _creditFees(5 ether);
        vm.expectEmit(true, false, false, true, address(vault));
        emit Withdrawn(treasury, 2 ether);
        vm.prank(owner);
        vault.withdraw(treasury, 2 ether);
        assertEq(treasury.balance, 2 ether);
        assertEq(vault.balance(), 3 ether);
    }

    function test_withdrawAll() public {
        _creditFees(7 ether);
        vm.prank(owner);
        assertEq(vault.withdrawAll(treasury), 7 ether);
        assertEq(treasury.balance, 7 ether);
        assertEq(vault.balance(), 0);
        vm.prank(owner);
        assertEq(vault.withdrawAll(treasury), 0);
    }

    function test_withdrawChecks() public {
        _creditFees(1 ether);
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(OysBioFeeVault.InsufficientBalance.selector, 1 ether, 1 ether + 1));
        vault.withdraw(treasury, 1 ether + 1);
        vm.expectRevert(OysBioFeeVault.ZeroAddress.selector);
        vault.withdraw(payable(address(0)), 1);
        vm.expectRevert(OysBioFeeVault.ZeroAddress.selector);
        vault.withdrawAll(payable(address(0)));
        Refuser r = new Refuser();
        vm.expectRevert(OysBioFeeVault.TransferFailed.selector);
        vault.withdraw(payable(address(r)), 1);
        vm.stopPrank();
        assertEq(vault.balance(), 1 ether);
    }

    function test_withdrawToken() public {
        VaultToken t = new VaultToken();
        t.mint(address(vault), 100);
        vm.expectEmit(true, true, false, true, address(vault));
        emit TokenWithdrawn(address(t), treasury, 60);
        vm.prank(owner);
        vault.withdrawToken(t, treasury, 60);
        assertEq(t.balanceOf(treasury), 60);
        assertEq(t.balanceOf(address(vault)), 40);
        vm.startPrank(owner);
        vm.expectRevert(OysBioFeeVault.ZeroAddress.selector);
        vault.withdrawToken(t, address(0), 1);
        vm.expectRevert();
        vault.withdrawToken(t, treasury, 41);
        vm.stopPrank();
    }

    function test_twoStepOwnership() public {
        address next = makeAddr("next");
        vm.expectEmit(true, true, false, false, address(vault));
        emit OwnershipTransferStarted(owner, next);
        vm.prank(owner);
        vault.transferOwnership(next);
        // Nothing changes until the named account accepts.
        assertEq(vault.owner(), owner);
        assertEq(vault.pendingOwner(), next);
        vm.prank(stranger);
        vm.expectRevert(OysBioFeeVault.NotPendingOwner.selector);
        vault.acceptOwnership();
        _creditFees(1 ether);
        vm.prank(next);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdraw(payable(next), 1);

        vm.expectEmit(true, true, false, false, address(vault));
        emit OwnershipTransferred(owner, next);
        vm.prank(next);
        vault.acceptOwnership();
        assertEq(vault.owner(), next);
        assertEq(vault.pendingOwner(), address(0));
        // The old owner is out.
        vm.prank(owner);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdraw(treasury, 1);
        vm.prank(next);
        vault.withdraw(treasury, 1 ether);
        assertEq(treasury.balance, 1 ether);
    }

    function test_cancelPendingOwner() public {
        address next = makeAddr("next");
        vm.startPrank(owner);
        vault.transferOwnership(next);
        vault.transferOwnership(address(0));
        vm.stopPrank();
        vm.prank(next);
        vm.expectRevert(OysBioFeeVault.NotPendingOwner.selector);
        vault.acceptOwnership();
        // With no pending owner nobody can accept, not even address(0).
        vm.prank(address(0));
        vm.expectRevert(OysBioFeeVault.NotPendingOwner.selector);
        vault.acceptOwnership();
        assertEq(vault.owner(), owner);
    }

    /// A contract owner that withdraws again from inside its payment still cannot take more than the vault holds.
    function test_reentrantOwner() public {
        GreedyOwner g = new GreedyOwner();
        g.set(vault);
        vm.prank(owner);
        vault.transferOwnership(address(g));
        g.accept();
        _creditFees(4 ether);
        g.take(1 ether);
        assertEq(address(g).balance, 4 ether);
        assertEq(vault.balance(), 0);
    }

    function testFuzz_withdrawConservesCoins(uint96 fees, uint96 amount) public {
        _creditFees(fees);
        vm.prank(owner);
        if (amount > fees) {
            vm.expectRevert(abi.encodeWithSelector(OysBioFeeVault.InsufficientBalance.selector, uint256(fees), uint256(amount)));
            vault.withdraw(treasury, amount);
            assertEq(vault.balance(), fees);
        } else {
            vault.withdraw(treasury, amount);
            assertEq(vault.balance() + treasury.balance, fees);
        }
    }

    function testFuzz_strangersCannotTouch(address who, uint96 fees) public {
        vm.assume(who != owner);
        _creditFees(fees);
        vm.startPrank(who);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdraw(payable(who), 0);
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.withdrawAll(payable(who));
        vm.expectRevert(OysBioFeeVault.NotOwner.selector);
        vault.transferOwnership(who);
        vm.stopPrank();
        assertEq(vault.balance(), fees);
        assertEq(vault.owner(), owner);
    }
}
