// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioHolderStaking} from "oysbio/OysBioHolderStaking.sol";

/// Random holders stake in the flexible (7%) and 1-year (10%) plans, claim and unstake while time
/// passes, the pool is funded, rates change and the admin withdraws from the free pool.
contract HolderStakingHandler is Test {
    OysBioHolderStaking public s;
    address public admin;
    address[] public users;
    uint256 public deposited;
    uint256 public returned;
    uint256 public funded;
    uint256 public poolOut;
    uint256 public rewardsOut;

    constructor(OysBioHolderStaking s_, address admin_) {
        s = s_;
        admin = admin_;
        for (uint256 i; i < 5; i++) users.push(address(uint160(0xB000 + i)));
    }

    function stake(uint256 i, uint256 plan, uint256 amount) external {
        address u = users[i % users.length];
        amount = bound(amount, 100 ether, 50_000 ether);
        vm.deal(u, amount);
        vm.prank(u);
        try s.stake{value: amount}(plan % 2) { deposited += amount; } catch {}
    }

    function unstake(uint256 i, uint256 id) external {
        address u = users[i % users.length];
        uint256 b = u.balance;
        uint256 owedBefore = s.totalPaid();
        vm.prank(u);
        try s.unstake(id % 20) returns (uint256 amount) {
            returned += amount;
            rewardsOut += s.totalPaid() - owedBefore;
            assertEq(u.balance - b, amount + (s.totalPaid() - owedBefore));
        } catch {}
    }

    function claim(uint256 i, uint256 id) external {
        address u = users[i % users.length];
        uint256 before = s.totalPaid();
        vm.prank(u);
        try s.claim(id % 20) { rewardsOut += s.totalPaid() - before; } catch {}
    }

    function fund(uint256 amount) external {
        amount = bound(amount, 0, 5_000 ether);
        vm.deal(address(this), amount);
        (bool ok,) = address(s).call{value: amount}("");
        require(ok);
        funded += amount;
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 120 days));
    }

    function setRate(uint256 plan, uint256 bps) external {
        vm.prank(admin);
        try s.setPlan(plan % 2, uint16(bound(bps, 0, 3000)), true) {} catch {}
    }

    function withdraw(uint256 amount) external {
        uint256 pool = s.rewardPool();
        uint256 owed = s.totalOwed();
        uint256 free = pool > owed ? pool - owed : 0;
        amount = bound(amount, 0, free);
        vm.prank(admin);
        s.withdrawRewardPool(payable(address(0xFEE)), amount);
        poolOut += amount;
    }

    receive() external payable {}
}

contract HolderStakingInvariantTest is Test {
    OysBioHolderStaking s;
    HolderStakingHandler h;
    address constant ADMIN = address(0xA11CE);

    function setUp() public {
        uint64[] memory locks = new uint64[](2);
        locks[1] = 365 days;
        uint16[] memory aprs = new uint16[](2);
        aprs[0] = 700;
        aprs[1] = 1000;
        s = new OysBioHolderStaking(ADMIN, address(0x6A2D), 100 ether, 1_000_000 ether, locks, aprs);
        h = new HolderStakingHandler(s, ADMIN);
        targetContract(address(h));
    }

    /// The balance always covers every stake: rewards and withdrawals only ever come from the pool.
    function invariant_stakesCovered() public view {
        assertGe(address(s).balance, s.totalStaked());
    }

    /// Stakes are conserved: what came in is either still staked or was returned.
    function invariant_stakesConserved() public view {
        assertEq(h.deposited(), s.totalStaked() + h.returned());
    }

    /// Every OYS that left as a reward or withdrawal was funded: no stake paid a reward.
    function invariant_rewardsFromPoolOnly() public view {
        assertEq(address(s).balance, h.deposited() - h.returned() + h.funded() - h.rewardsOut() - h.poolOut());
        assertEq(s.totalPaid(), h.rewardsOut());
    }

    /// Sum of open stakes and owed rewards over all positions matches the totals.
    function invariant_totalsMatchPositions() public view {
        uint256 staked;
        uint256 owed;
        for (uint256 i; i < 5; i++) {
            (OysBioHolderStaking.Position[] memory list,) = s.positionsOf(address(uint160(0xB000 + i)));
            for (uint256 j; j < list.length; j++) {
                staked += list[j].amount;
                owed += list[j].owed;
            }
        }
        assertEq(staked, s.totalStaked());
        assertEq(owed, s.totalOwed());
    }
}

contract HolderStakingTest is Test {
    OysBioHolderStaking s;
    address constant ADMIN = address(0xA11CE);
    address constant U = address(0xBEEF);

    function setUp() public {
        uint64[] memory locks = new uint64[](2);
        locks[1] = 365 days;
        uint16[] memory aprs = new uint16[](2);
        aprs[0] = 700;
        aprs[1] = 1000;
        s = new OysBioHolderStaking(ADMIN, address(0x6A2D), 100 ether, 100_000_000 ether, locks, aprs);
        vm.deal(address(this), 10_000_000 ether);
        (bool ok,) = address(s).call{value: 10_000_000 ether}("");
        require(ok);
    }

    /// Reward = amount x rate x time / (10,000 x 365 days), for random amounts, plans and times.
    function testFuzz_rewardFormula(uint256 amount, uint256 plan, uint256 dt) public {
        amount = bound(amount, 100 ether, 10_000_000 ether);
        plan = plan % 2;
        dt = bound(dt, 365 days, 4 * 365 days);
        vm.deal(U, amount);
        vm.prank(U);
        s.stake{value: amount}(plan);
        vm.warp(block.timestamp + dt);
        uint256 b = U.balance;
        vm.prank(U);
        s.unstake(0);
        uint256 bps = plan == 0 ? 700 : 1000;
        assertEq(U.balance - b, amount + (amount * bps * dt) / (10_000 * 365 days));
    }

    /// One year locked at 10%: unstake refused a second before the year, full 10% after.
    function test_lockedYear() public {
        vm.deal(U, 1_000_000 ether);
        vm.prank(U);
        s.stake{value: 1_000_000 ether}(1);
        vm.warp(block.timestamp + 365 days - 1);
        vm.prank(U);
        vm.expectRevert();
        s.unstake(0);
        vm.warp(block.timestamp + 1);
        uint256 b = U.balance;
        vm.prank(U);
        s.unstake(0);
        assertEq(U.balance - b, 1_100_000 ether);
    }

    /// After the end of the program no rewards accrue, and an ended program cannot be reopened.
    function test_rewardsEnd() public {
        vm.deal(U, 1000 ether);
        vm.prank(U);
        s.stake{value: 1000 ether}(0);
        uint256 end = block.timestamp + 30 days;
        vm.prank(ADMIN);
        s.setRewardsEnd(end);
        vm.warp(end + 300 days);
        uint256 b = U.balance;
        vm.prank(U);
        s.unstake(0);
        uint256 want = 1000 ether + (uint256(1000 ether) * 700 * 30 days) / (10_000 * 365 days);
        assertEq(U.balance - b, want);
        vm.prank(ADMIN);
        vm.expectRevert();
        s.setRewardsEnd(0);
    }
}
