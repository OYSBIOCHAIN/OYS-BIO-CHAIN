// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {OysBioRemoteDeposits, RemoteDepositAccount, RemoteTerms, AcrossQuote, IAcrossSpokePool, IRemoteWarp} from "oysbio/intents/OysBioRemoteDeposits.sol";

/// WETH9-like wrapped coin.
contract RMWeth is ERC20 {
    constructor() ERC20("Wrapped Ether", "WETH") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 a) external {
        _burn(msg.sender, a);
        payable(msg.sender).transfer(a);
    }
}

/// Across SpokePool stand-in: the address form of depositV3 with the coin, recording what it was given.
contract RMSpoke {
    address public immutable wrappedNativeToken;
    address public lastDepositor;
    address public lastRecipient;
    address public lastOutputToken;
    uint256 public lastInput;
    uint256 public lastOutput;
    uint256 public lastChain;
    uint256 public count;

    constructor(address w) {
        wrappedNativeToken = w;
    }

    /// @dev depositV3(...) decoded from the calldata in parts (twelve named parameters do not fit the stack)
    fallback() external payable {
        require(msg.sig == bytes4(keccak256("depositV3(address,address,address,address,uint256,uint256,uint256,address,uint32,uint32,uint32,bytes)")), "unknown");
        address inputToken;
        (lastDepositor, lastRecipient, inputToken) = abi.decode(msg.data[4:100], (address, address, address));
        (lastOutputToken, lastInput, lastOutput) = abi.decode(msg.data[100:196], (address, uint256, uint256));
        lastChain = abi.decode(msg.data[196:228], (uint256));
        uint256 off = abi.decode(msg.data[356:388], (uint256));
        uint256 len = abi.decode(msg.data[4 + off:36 + off], (uint256));
        require(inputToken == wrappedNativeToken && msg.value == lastInput && len == 0, "bad deposit");
        count++;
    }
}

/// Native warp route stand-in (HypNative of Hyperlane 12.3.0: amount plus fee in the coin).
contract RMWarp {
    struct Quote {
        address token;
        uint256 amount;
    }

    uint256 public fee;
    uint256 public lastAmount;
    uint256 public lastValue;

    function setFee(uint256 f) external {
        fee = f;
    }

    function token() external pure returns (address) {
        return address(0);
    }

    function quoteTransferRemote(uint32, bytes32, uint256 amount) external view returns (Quote[] memory q) {
        q = new Quote[](3);
        q[0] = Quote(address(0), fee);
        q[1] = Quote(address(0), amount);
        q[2] = Quote(address(0), 0);
    }

    function transferRemote(uint32, bytes32, uint256 amount) external payable returns (bytes32) {
        require(msg.value >= amount + fee, "Native: amount exceeds msg.value");
        lastAmount = amount;
        lastValue = msg.value;
        return keccak256(abi.encode(amount, block.number));
    }
}

contract RemoteDepositsTest is Test {
    RMWeth weth;
    RMSpoke spoke;
    RMWarp warp;
    OysBioRemoteDeposits f;
    address user = address(0xA11CE);
    address recipient = address(0xB0B);
    address keeper = address(0xCAFE);
    address constant FAR_WETH = address(0xFA12);

    function setUp() public {
        vm.warp(1_800_000_000);
        weth = new RMWeth();
        spoke = new RMSpoke(address(weth));
        warp = new RMWarp();
        f = new OysBioRemoteDeposits(IAcrossSpokePool(address(spoke)), IRemoteWarp(address(warp)), 69797);
        vm.deal(user, 1e30);
        vm.deal(keeper, 1e30);
    }

    function _across(uint256 minIn, uint256 minOut, bytes32 id) internal view returns (RemoteTerms memory) {
        return RemoteTerms(0, minIn, 4663, recipient, FAR_WETH, minOut, user, block.timestamp + 3600, id);
    }

    function _q(uint256 out) internal view returns (AcrossQuote memory) {
        return AcrossQuote(out, address(0), uint32(block.timestamp - 5), uint32(block.timestamp + 3600), 0);
    }

    /// Whatever arrives (coin and wrapped coin together) goes into one Across deposit, in full, to the recipient of the
    /// terms on their chain, with the refund address as depositor; nothing stays; the caller's value comes back.
    function testFuzz_across(uint96 coin, uint96 wrapped, uint16 feeBps, uint96 budget) public {
        uint256 amount = uint256(coin) + uint256(wrapped);
        vm.assume(amount > 0);
        feeBps = uint16(bound(feeBps, 0, 10_000));
        uint256 out = amount - (amount * feeBps) / 10_000;
        vm.assume(out > 0);
        RemoteTerms memory t = _across(amount, out, keccak256(abi.encode(coin, wrapped, feeBps)));
        address dep = f.addressOf(t);
        vm.startPrank(user);
        if (coin > 0) payable(dep).transfer(coin);
        if (wrapped > 0) {
            weth.deposit{value: wrapped}();
            weth.transfer(dep, wrapped);
        }
        vm.stopPrank();
        uint256 k0 = keeper.balance;
        vm.prank(keeper);
        f.execute{value: budget}(t, _q(out));
        assertEq(keeper.balance, k0, "the caller's value came back");
        assertEq(spoke.lastInput(), amount);
        assertEq(spoke.lastOutput(), out);
        assertEq(spoke.lastDepositor(), user);
        assertEq(spoke.lastRecipient(), recipient);
        assertEq(spoke.lastOutputToken(), FAR_WETH);
        assertEq(spoke.lastChain(), 4663);
        assertEq(dep.balance, 0);
        assertEq(weth.balanceOf(dep), 0);
        assertEq(address(f).balance, 0);
    }

    /// A quote below the terms' minimum, or above what arrived, never moves anything.
    function testFuzz_acrossBelowMinimum(uint96 amount, uint96 minOut, uint96 out) public {
        vm.assume(amount > 0 && minOut > 0);
        vm.assume(out < minOut || out > amount);
        RemoteTerms memory t = _across(amount, minOut, keccak256(abi.encode(amount, minOut, out)));
        address dep = f.addressOf(t);
        vm.prank(user);
        payable(dep).transfer(amount);
        vm.prank(keeper);
        vm.expectRevert();
        f.execute(t, _q(out));
        assertEq(dep.balance, amount, "the deposit stays for the refund");
    }

    /// The bridge: all of it into the warp route, the route's fee from the caller's budget, the rest of the budget back.
    function testFuzz_warp(uint96 amount, uint64 fee, uint96 extra) public {
        vm.assume(amount > 0);
        warp.setFee(fee);
        RemoteTerms memory t = RemoteTerms(1, amount, 0, address(0xD0D0), address(0), 0, user, block.timestamp + 3600, keccak256(abi.encode(amount, fee)));
        address dep = f.addressOf(t);
        vm.prank(user);
        payable(dep).transfer(amount);
        uint256 k0 = keeper.balance;
        vm.prank(keeper);
        f.execute{value: uint256(fee) + extra}(t, _q(0));
        assertEq(keeper.balance, k0 - fee, "the caller paid the route fee only");
        assertEq(warp.lastAmount(), amount);
        assertEq(warp.lastValue(), uint256(amount) + fee);
        assertEq(dep.balance, 0);
    }

    /// PAY (NEAR Intents): everything that arrived, coin and wrapped coin, goes to the one address of the terms and
    /// nowhere else; the caller's value comes back.
    function testFuzz_pay(uint96 coin, uint96 wrapped, address payee, uint96 budget) public {
        vm.assume(payee.code.length == 0 && uint160(payee) > 0xffff && payee != user && payee != keeper && payee != address(f));
        uint256 amount = uint256(coin) + uint256(wrapped);
        vm.assume(amount > 0);
        RemoteTerms memory t = RemoteTerms(2, amount, 0, payee, address(0), 0, user, block.timestamp + 3600, keccak256(abi.encode(coin, wrapped, payee)));
        address dep = f.addressOf(t);
        vm.startPrank(user);
        if (coin > 0) payable(dep).transfer(coin);
        if (wrapped > 0) {
            weth.deposit{value: wrapped}();
            weth.transfer(dep, wrapped);
        }
        vm.stopPrank();
        uint256 p0 = payee.balance;
        uint256 k0 = keeper.balance;
        vm.prank(keeper);
        f.execute{value: budget}(t, _q(0));
        assertEq(payee.balance - p0, amount);
        assertEq(keeper.balance, k0);
        assertEq(dep.balance, 0);
        assertEq(weth.balanceOf(dep), 0);
        assertEq(spoke.count(), 0, "no Across deposit");
    }

    /// Before the deadline nothing can be refunded; after it everything goes to the refund address and nowhere else.
    function testFuzz_refund(uint96 coin, uint96 wrapped, address caller) public {
        vm.assume(caller != user && caller.code.length == 0 && uint160(caller) > 0xffff);
        uint256 amount = uint256(coin) + uint256(wrapped);
        vm.assume(amount > 0);
        RemoteTerms memory t = _across(amount + 1, 1, keccak256(abi.encode(coin, wrapped, caller)));
        address dep = f.addressOf(t);
        vm.startPrank(user);
        if (coin > 0) payable(dep).transfer(coin);
        if (wrapped > 0) {
            weth.deposit{value: wrapped}();
            weth.transfer(dep, wrapped);
        }
        vm.stopPrank();
        vm.prank(caller);
        vm.expectRevert(bytes("RemoteDeposit: not refundable before the deadline"));
        f.refund(t);
        vm.warp(t.deadline + 1);
        uint256 u0 = user.balance;
        uint256 c0 = caller.balance;
        vm.prank(caller);
        f.refund(t);
        assertEq(user.balance - u0, amount);
        assertEq(caller.balance, c0);
        assertEq(dep.balance, 0);
        assertEq(weth.balanceOf(dep), 0);
    }
}
