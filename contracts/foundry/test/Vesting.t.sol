// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioVesting} from "oysbio/OysBioVesting.sol";

contract ReenteringBeneficiary {
    OysBioVesting public v;
    uint256 public calls;
    function set(OysBioVesting v_) external { v = v_; }
    receive() external payable {
        calls++;
        if (calls < 3) v.release();
    }
}

contract VestingTest is Test {
    address constant B = address(0xB0B);

    function _times(uint256 n, uint256 start, uint256 step) internal pure returns (uint256[] memory t) {
        t = new uint256[](n);
        for (uint256 i = 0; i < n; i++) t[i] = start + (i + 1) * step;
    }

    function _model(uint256[] memory t, uint256 total, uint256 time) internal pure returns (uint256) {
        uint256 passed;
        for (uint256 i = 0; i < t.length; i++) if (t[i] <= time) passed++;
        return total * passed / t.length;
    }

    function testFuzz_vestedIsMonotonicBoundedAndComplete(uint8 nRaw, uint96 totalRaw, uint32 stepRaw, uint64 t1, uint64 t2) public {
        uint256 n = bound(nRaw, 1, 120);
        uint256 total = bound(totalRaw, 1, 1e27);
        uint256 step = bound(stepRaw, 1, 400 days);
        uint256 start = block.timestamp;
        uint256[] memory t = _times(n, start, step);
        OysBioVesting v = new OysBioVesting{value: total}(B, t);
        (uint256 a, uint256 b) = t1 <= t2 ? (uint256(t1), uint256(t2)) : (uint256(t2), uint256(t1));
        assertEq(v.vestedAmount(a), _model(t, total, a), "matches the model at a");
        assertEq(v.vestedAmount(b), _model(t, total, b), "matches the model at b");
        uint256 k = bound(uint256(t1) ^ uint256(t2), 0, n - 1);
        assertEq(v.vestedAmount(t[k]), _model(t, total, t[k]), "on a date");
        assertEq(v.vestedAmount(t[k] - 1), _model(t, total, t[k] - 1), "just before a date");
        assertEq(v.vestedAmount(t[k] + 1), _model(t, total, t[k] + 1), "just after a date");
        assertLe(v.vestedAmount(a), v.vestedAmount(b), "monotonic");
        assertLe(v.vestedAmount(b), total, "bounded");
        assertEq(v.vestedAmount(start + n * step), total, "everything at the last date");
        assertEq(v.vestedAmount(start), 0, "nothing before the first date");
        if (n > 1) {
            uint256 first = v.vestedAmount(start + step);
            uint256 second = v.vestedAmount(start + 2 * step) - first;
            assertLe(first > second ? first - second : second - first, 1, "equal parts");
        }
    }

    function testFuzz_releasePaysExactlyWhatIsDue(uint8 nRaw, uint96 totalRaw, uint32 warpRaw, address caller) public {
        vm.assume(caller != address(0));
        uint256 n = bound(nRaw, 1, 48);
        uint256 total = bound(totalRaw, 1, 1e27);
        uint256[] memory t = _times(n, block.timestamp, 30 days);
        OysBioVesting v = new OysBioVesting{value: total}(B, t);
        vm.warp(block.timestamp + bound(warpRaw, 0, (n + 2) * 30 days));
        uint256 due = v.releasable();
        assertEq(due, _model(t, total, block.timestamp), "releasable matches the model");
        uint256 callerBefore = caller.balance;
        if (due == 0) {
            vm.prank(caller);
            vm.expectRevert(OysBioVesting.NothingToRelease.selector);
            v.release();
            return;
        }
        vm.prank(caller);
        v.release();
        assertEq(B.balance, due, "beneficiary got what was due");
        assertEq(v.released(), due);
        assertEq(address(v).balance, total - due);
        if (caller != B) assertEq(caller.balance, callerBefore, "caller gets nothing");
        vm.prank(caller);
        vm.expectRevert(OysBioVesting.NothingToRelease.selector);
        v.release();
    }

    function testFuzz_constructorRejectsBadSchedules(uint8 nRaw, uint8 badIndex, bool equal) public {
        uint256 n = bound(nRaw, 2, 120);
        uint256[] memory t = _times(n, 1000, 7);
        uint256 i = bound(badIndex, 1, n - 1);
        t[i] = equal ? t[i - 1] : t[i - 1] - 1;
        vm.expectRevert(OysBioVesting.BadSchedule.selector);
        new OysBioVesting(B, t);
    }

    function test_constructorEdges() public {
        vm.expectRevert(OysBioVesting.BadSchedule.selector);
        new OysBioVesting(B, new uint256[](0));
        vm.expectRevert(OysBioVesting.BadSchedule.selector);
        new OysBioVesting(B, _times(121, 1000, 7));
        vm.expectRevert(OysBioVesting.ZeroBeneficiary.selector);
        new OysBioVesting(address(0), _times(3, 1000, 7));
        assertEq(new OysBioVesting(B, _times(1, 1000, 7)).releaseCount(), 1);
        assertEq(new OysBioVesting(B, _times(120, 1000, 7)).releaseCount(), 120);
    }

    function test_reentrantBeneficiaryCannotTakeMore() public {
        ReenteringBeneficiary rb = new ReenteringBeneficiary();
        OysBioVesting v = new OysBioVesting{value: 10 ether}(address(rb), _times(2, block.timestamp, 10));
        rb.set(v);
        vm.warp(block.timestamp + 11);
        vm.expectRevert(OysBioVesting.TransferFailed.selector);
        v.release();
        assertEq(address(v).balance, 10 ether);
        assertEq(v.released(), 0);
    }
}

contract VestingHandler is Test {
    OysBioVesting public v;
    address public immutable beneficiary;
    uint256 public deposited;
    uint256 public releases;

    constructor(OysBioVesting v_, address b, uint256 initial) {
        v = v_;
        beneficiary = b;
        deposited = initial;
    }

    function warp(uint32 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 60 days));
    }

    function release(address caller) external {
        if (v.releasable() == 0) return;
        vm.prank(caller == address(0) ? address(1) : caller);
        v.release();
        releases++;
    }

    function deposit(uint96 amount) external {
        uint256 a = bound(amount, 1, 1e24);
        vm.deal(address(this), a);
        (bool ok, ) = address(v).call{value: a}("");
        require(ok, "deposit");
        deposited += a;
    }
}

contract VestingInvariantTest is Test {
    OysBioVesting v;
    VestingHandler h;
    address constant B = address(0xBEEF);
    uint256 constant TOTAL = 150_000_000 ether;
    uint256 lastDate;
    uint256[] dates;

    function setUp() public {
        uint256[] memory t = new uint256[](18);
        for (uint256 i = 0; i < 18; i++) t[i] = block.timestamp + (7 + i) * 30 days;
        lastDate = t[17];
        dates = t;
        v = new OysBioVesting{value: TOTAL}(B, t);
        h = new VestingHandler(v, B, TOTAL);
        targetContract(address(h));
    }

    function invariant_conservation() public view {
        assertEq(address(v).balance + v.released(), h.deposited());
        assertEq(B.balance, v.released(), "only the beneficiary receives");
    }

    function invariant_neverAheadOfSchedule() public view {
        uint256 passed;
        for (uint256 i = 0; i < dates.length; i++) if (dates[i] <= block.timestamp) passed++;
        uint256 vested = h.deposited() * passed / dates.length;
        assertEq(v.vestedAmount(block.timestamp), vested, "vested matches the model");
        assertLe(v.released(), vested, "never released ahead of the schedule");
        assertEq(v.releasable(), vested - v.released());
    }

    function invariant_everythingAfterTheLastDate() public view {
        if (block.timestamp >= lastDate) assertEq(v.releasable(), address(v).balance);
        else assertLt(v.vestedAmount(block.timestamp), v.total() + 1);
    }

    function invariant_fixedBeneficiaryAndSchedule() public view {
        assertEq(v.beneficiary(), B);
        assertEq(v.releaseCount(), 18);
    }
}
