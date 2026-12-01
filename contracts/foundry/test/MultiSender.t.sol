// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {stdError} from "forge-std/StdError.sol";
import {OysBioMultiSender} from "oysbio/OysBioMultiSender.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "oz54/token/ERC20/ERC20.sol";

contract TestToken is ERC20 {
    constructor() ERC20("Test", "TST") {}
    function mint(address to, uint256 v) external { _mint(to, v); }
}

contract ReentrantReceiver {
    OysBioMultiSender ms;
    bool public reentered;
    bytes public lastError;
    constructor(OysBioMultiSender ms_) payable { ms = ms_; }
    receive() external payable {
        if (msg.sender != address(ms) || lastError.length != 0 || reentered) return;
        address[] memory r = new address[](1);
        r[0] = address(0xBEEF);
        try ms.disperseNativeEqual{value: 1}(bytes32(0), r, 1) {
            reentered = true;
        } catch (bytes memory err) {
            lastError = err;
        }
    }
}

contract RejectingReceiver {
    receive() external payable {
        revert("no OYS please");
    }
}

contract MultiSenderTest is Test {
    OysBioMultiSender ms;
    TestToken token;

    function setUp() public {
        ms = new OysBioMultiSender();
        token = new TestToken();
    }

    function _recipients(uint256 n, uint256 seed) internal pure returns (address[] memory r) {
        r = new address[](n);
        for (uint256 i = 0; i < n; i++) r[i] = address(uint160(uint256(keccak256(abi.encode(seed, i))) | 0x10000));
    }

    function testFuzz_nativeVariable(uint8 nRaw, uint256 seed) public {
        uint256 n = bound(nRaw, 1, 60);
        address[] memory r = _recipients(n, seed);
        uint256[] memory a = new uint256[](n);
        uint256 sum;
        for (uint256 i = 0; i < n; i++) {
            a[i] = bound(uint256(keccak256(abi.encode(seed, "a", i))), 1, 1e24);
            sum += a[i];
        }
        uint256[] memory before = new uint256[](n);
        for (uint256 i = 0; i < n; i++) before[i] = r[i].balance;
        vm.deal(address(this), sum);
        ms.disperseNativeVariable{value: sum}(keccak256("b"), r, a);
        for (uint256 i = 0; i < n; i++) {
            uint256 expected = before[i];
            for (uint256 j = 0; j < n; j++) if (r[j] == r[i]) expected += a[j];
            assertEq(r[i].balance, expected, "recipient balance");
        }
        assertEq(address(ms).balance, 0, "keeps nothing");
    }

    function testFuzz_valueMismatchReverts(uint8 nRaw, uint64 amount, uint64 delta) public {
        uint256 n = bound(nRaw, 1, 20);
        uint256 amt = bound(amount, 1, 1e18);
        uint256 d = bound(delta, 1, 1e18);
        address[] memory r = _recipients(n, amount);
        vm.deal(address(this), amt * n + d);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSender.ValueMismatch.selector, amt * n, amt * n + d));
        ms.disperseNativeEqual{value: amt * n + d}(bytes32(0), r, amt);
    }

    function testFuzz_tokenEqual(uint8 nRaw, uint96 amount) public {
        uint256 n = bound(nRaw, 1, 60);
        uint256 amt = bound(amount, 1, 1e24);
        address[] memory r = _recipients(n, amount);
        token.mint(address(this), amt * n);
        token.approve(address(ms), amt * n);
        ms.disperseTokenEqual(bytes32(0), IERC20(address(token)), r, amt);
        assertEq(token.balanceOf(address(ms)), 0);
        assertEq(token.balanceOf(address(this)), 0);
        assertEq(token.allowance(address(this), address(ms)), 0, "approval used up exactly");
    }

    function testFuzz_invalidEntryRevertsWholeBatch(uint8 nRaw, uint8 badRaw, uint8 kind) public {
        uint256 n = bound(nRaw, 1, 30);
        uint256 bad = bound(badRaw, 0, n - 1);
        address[] memory r = _recipients(n, uint256(keccak256(abi.encode(nRaw, badRaw, kind))));
        uint256[] memory a = new uint256[](n);
        for (uint256 i = 0; i < n; i++) a[i] = 1 ether;
        uint256 k = kind % 4;
        bytes memory err;
        if (k == 0) {
            r[bad] = address(0);
            err = abi.encodeWithSelector(OysBioMultiSender.InvalidRecipient.selector, bad, address(0));
        } else if (k == 1) {
            r[bad] = address(ms);
            err = abi.encodeWithSelector(OysBioMultiSender.InvalidRecipient.selector, bad, address(ms));
        } else if (k == 2) {
            a[bad] = 0;
            err = abi.encodeWithSelector(OysBioMultiSender.ZeroAmount.selector, bad);
        } else {
            r[bad] = address(new RejectingReceiver());
            err = abi.encodeWithSelector(OysBioMultiSender.NativeTransferFailed.selector, bad, r[bad]);
        }
        uint256 sum = k == 2 ? (n - 1) * 1 ether : n * 1 ether;
        vm.deal(address(this), sum);
        vm.expectRevert(err);
        ms.disperseNativeVariable{value: sum}(bytes32(0), r, a);
        assertEq(address(this).balance, sum, "nothing left the sender");
        assertEq(address(ms).balance, 0);
    }

    function testFuzz_overflowingTotalReverts(uint256 big) public {
        uint256 a0 = bound(big, type(uint256).max / 2 + 1, type(uint256).max);
        address[] memory r = _recipients(2, big);
        uint256[] memory a = new uint256[](2);
        a[0] = a0;
        a[1] = a0;
        vm.expectRevert(stdError.arithmeticError);
        ms.disperseNativeVariable(bytes32(0), r, a);
        vm.expectRevert(stdError.arithmeticError);
        ms.disperseNativeEqual(bytes32(0), r, a0);
        vm.expectRevert(stdError.arithmeticError);
        ms.disperseTokenEqual(bytes32(0), IERC20(address(token)), r, a0);
    }

    function test_reentrancyFromRecipientIsBlocked() public {
        vm.deal(address(this), 1 ether + 1);
        ReentrantReceiver rr = new ReentrantReceiver{value: 1}(ms);
        address[] memory r = new address[](1);
        r[0] = address(rr);
        ms.disperseNativeEqual{value: 1 ether}(bytes32(0), r, 1 ether);
        assertFalse(rr.reentered(), "nested call did not run");
        assertEq(rr.lastError(), abi.encodeWithSignature("ReentrancyGuardReentrantCall()"), "refused by the guard");
        assertEq(address(rr).balance, 1 ether + 1, "kept its own wei, received the batch");
        assertEq(address(0xBEEF).balance, 0);
        assertEq(address(ms).balance, 0);
    }
}

contract MultiSenderHandler is Test {
    OysBioMultiSender public ms;
    TestToken public token;
    constructor(OysBioMultiSender ms_, TestToken t) { ms = ms_; token = t; }

    function native(uint8 nRaw, uint64 amount, uint256 seed) external {
        uint256 n = bound(nRaw, 1, 10);
        uint256 amt = bound(amount, 1, 1e18);
        address[] memory r = new address[](n);
        for (uint256 i = 0; i < n; i++) r[i] = address(uint160(uint256(keccak256(abi.encode(seed, i))) | 0x10000));
        vm.deal(address(this), amt * n);
        ms.disperseNativeEqual{value: amt * n}(bytes32(seed), r, amt);
    }

    function tokens(uint8 nRaw, uint64 amount, uint256 seed) external {
        uint256 n = bound(nRaw, 1, 10);
        uint256 amt = bound(amount, 1, 1e18);
        address[] memory r = new address[](n);
        for (uint256 i = 0; i < n; i++) r[i] = address(uint160(uint256(keccak256(abi.encode(seed, "t", i))) | 0x10000));
        token.mint(address(this), amt * n);
        token.approve(address(ms), amt * n);
        ms.disperseTokenEqual(bytes32(seed), IERC20(address(token)), r, amt);
    }

    function donate(uint64 amount) external {
        vm.deal(address(this), amount);
        (bool ok, ) = address(ms).call{value: amount}("");
        require(!ok || amount == 0, "contract accepted OYS");
    }
}

contract MultiSenderInvariantTest is Test {
    OysBioMultiSender ms;
    TestToken token;
    MultiSenderHandler h;

    function setUp() public {
        ms = new OysBioMultiSender();
        token = new TestToken();
        h = new MultiSenderHandler(ms, token);
        targetContract(address(h));
    }

    function invariant_holdsNothing() public view {
        assertEq(address(ms).balance, 0);
        assertEq(token.balanceOf(address(ms)), 0);
    }
}
