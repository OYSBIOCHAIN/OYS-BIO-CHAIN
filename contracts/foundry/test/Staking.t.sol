// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioValidatorStaking} from "oysbio/OysBioValidatorStaking.sol";

/// Random operators register, get activated, jailed, removed, slashed, claim and withdraw while
/// time passes, the pool is funded and the APR changes. Plays every role itself.
contract StakingHandler is Test {
    OysBioValidatorStaking public s;
    address[] public ops;
    uint256 public deposited; // stakes sent in
    uint256 public returned; // stakes withdrawn
    uint256 public slashedOut; // stakes sent to the treasury
    uint256 public funded; // reward pool funding
    uint256 public poolOut; // reward pool withdrawals by the admin

    constructor(OysBioValidatorStaking s_) {
        s = s_;
        for (uint256 i; i < 6; i++) ops.push(address(uint160(0xA000 + i)));
    }

    function _op(uint256 i) internal view returns (address) {
        return ops[i % ops.length];
    }

    function register(uint256 i, uint256 extra) external {
        address o = _op(i);
        uint256 amount = 1000 ether + bound(extra, 0, 5000 ether);
        vm.deal(o, amount);
        vm.prank(o);
        try s.register{value: amount}(address(uint160(uint256(keccak256(abi.encode(o, block.timestamp))))), "op", extra % 3) {
            deposited += amount;
        } catch {}
    }

    function addStake(uint256 i, uint256 amount) external {
        address o = _op(i);
        amount = bound(amount, 1, 1000 ether);
        vm.deal(o, amount);
        vm.prank(o);
        try s.addStake{value: amount}() {
            deposited += amount;
        } catch {}
    }

    function activate(uint256 i) external {
        vm.prank(s.registrar());
        try s.activate(_op(i)) {} catch {}
    }

    function jail(uint256 i) external {
        vm.prank(s.guardian());
        try s.jail(_op(i), "down") {} catch {}
    }

    function unjail(uint256 i) external {
        vm.prank(s.registrar());
        try s.unjail(_op(i)) {} catch {}
    }

    function exit(uint256 i, bool forced) external {
        if (forced) {
            vm.prank(s.registrar());
            try s.remove(_op(i), "removed") {} catch {}
        } else {
            vm.prank(_op(i));
            try s.requestExit() {} catch {}
        }
    }

    function withdraw(uint256 i) external {
        address o = _op(i);
        uint256 before = o.balance;
        vm.prank(o);
        try s.withdraw() {
            returned += o.balance - before;
        } catch {}
    }

    function claim(uint256 i) external {
        vm.prank(_op(i));
        try s.claim() {} catch {}
    }

    function slash(uint256 i, uint256 amount) external {
        address o = _op(i);
        (OysBioValidatorStaking.Validator memory v,) = s.validator(o);
        amount = bound(amount, 0, v.stake);
        vm.prank(s.admin());
        try s.slash(o, amount, "misconduct") {
            slashedOut += amount;
        } catch {}
    }

    function fund(uint256 amount) external {
        amount = bound(amount, 0, 500 ether);
        vm.deal(address(this), amount);
        (bool ok,) = address(s).call{value: amount}("");
        if (ok) funded += amount;
    }

    function drainPool(uint256 amount) external {
        amount = bound(amount, 0, s.rewardPool());
        vm.prank(s.admin());
        try s.withdrawRewardPool(address(0xBEEF), amount) {
            poolOut += amount;
        } catch {}
    }

    function setApr(uint256 term, uint256 bps) external {
        vm.prank(s.admin());
        try s.setTermApr(term % 3, bound(bps, 0, 5000)) {} catch {}
    }

    function relock(uint256 i, uint256 term) external {
        vm.prank(_op(i));
        try s.relock(term % 3) {} catch {}
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 30 days));
    }

    function opsLength() external view returns (uint256) {
        return ops.length;
    }

    receive() external payable {}
}

contract StakingTest is Test {
    OysBioValidatorStaking internal s;
    StakingHandler internal h;
    address constant ADMIN = address(0xAD);
    address constant REG = address(0x4E6);
    address constant GUARD = address(0x6A);
    address constant TREASURY = address(0x7E);

    function _durations() internal pure returns (uint256[] memory d) {
        d = new uint256[](3);
        d[0] = 182 days;
        d[1] = 365 days;
        d[2] = 3 * 365 days;
    }

    function _aprs() internal pure returns (uint256[] memory a) {
        a = new uint256[](3);
        a[0] = 1500;
        a[1] = 1700;
        a[2] = 2000;
    }

    function setUp() public {
        s = new OysBioValidatorStaking(ADMIN, REG, GUARD, TREASURY, 1000 ether, 3, 21 days, 10_000 ether, _durations(), _aprs());
        h = new StakingHandler(s);
        targetContract(address(h));
    }

    /// No stake can ever pay a reward: the balance always covers every locked stake.
    function invariant_stakesAlwaysCovered() public view {
        assertGe(address(s).balance, s.totalLocked());
    }

    /// Every stake that came in is still locked, was returned to its operator or was slashed.
    function invariant_stakesConserved() public view {
        assertEq(h.deposited(), s.totalLocked() + h.returned() + h.slashedOut());
        assertEq(TREASURY.balance, h.slashedOut());
    }

    /// Rewards paid never exceed what was put into the reward pool.
    function invariant_rewardsOnlyFromThePool() public view {
        assertLe(s.totalRewardsPaid() + h.poolOut(), h.funded());
        assertEq(address(s).balance, s.totalLocked() + h.funded() - s.totalRewardsPaid() - h.poolOut());
    }

    function invariant_slotsRespected() public view {
        assertLe(s.activeCount(), s.maxValidators());
        assertLe(s.pendingCount(), s.maxValidators());
    }

    /// The locked total equals the sum of the stakes that have not been withdrawn.
    function invariant_lockedMatchesStakes() public view {
        uint256 sum;
        address[] memory ops = s.operators();
        for (uint256 i; i < ops.length; i++) {
            (OysBioValidatorStaking.Validator memory v,) = s.validator(ops[i]);
            if (v.status != OysBioValidatorStaking.Status.Withdrawn) sum += v.stake;
        }
        assertEq(sum, s.totalLocked());
    }

    /// Accrual matches stake x APR x time for an active validator.
    function testFuzz_accrual(uint96 stakeRaw, uint32 secs, uint8 termRaw) public {
        uint256 stake = bound(stakeRaw, 1000 ether, 50_000_000 ether);
        uint256 term = termRaw % 3;
        uint256 apr = _aprs()[term];
        uint256 dt = bound(secs, 1, 3 * 365 days);
        OysBioValidatorStaking x = new OysBioValidatorStaking(ADMIN, REG, GUARD, TREASURY, 1000 ether, 3, 21 days, 10_000 ether, _durations(), _aprs());
        address o = address(0xC0FFEE);
        vm.deal(o, stake);
        vm.prank(o);
        x.register{value: stake}(address(0x5161), "op", term);
        vm.prank(REG);
        x.activate(o);
        vm.warp(block.timestamp + dt);
        (, uint256 pending) = x.validator(o);
        uint256 counted = stake < 10_000 ether ? stake : 10_000 ether;
        assertEq(pending, (counted * apr * dt) / (10_000 * 365 days));
    }

    /// The handler really exercises the contract (so the invariants are not vacuous).
    function test_handlerReachesEveryState() public {
        h.fund(400 ether);
        for (uint256 i; i < 6; i++) h.register(i, i * 100 ether);
        h.activate(0);
        h.activate(1);
        h.activate(2);
        h.warp(10 days);
        h.claim(0);
        h.jail(1);
        h.slash(2, 300 ether);
        vm.warp(block.timestamp + 200 days); // past the 182-day term of operator 0
        h.exit(0, false);
        h.warp(22 days);
        h.withdraw(0);
        assertGt(s.totalRewardsPaid(), 0);
        assertGt(h.returned(), 0);
        assertGt(h.slashedOut(), 0);
        (OysBioValidatorStaking.Validator memory v,) = s.validator(address(0xA001));
        assertEq(uint8(v.status), uint8(OysBioValidatorStaking.Status.Jailed));
    }
}
