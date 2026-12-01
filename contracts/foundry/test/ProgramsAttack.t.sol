// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioMining} from "oysbio/OysBioMining.sol";
import {OysBioValidatorStaking} from "oysbio/OysBioValidatorStaking.sol";
import {OysBioHolderStaking} from "oysbio/OysBioHolderStaking.sol";

/// Attacks on the mining contract before its Mainnet deployment (audit revision 7.8): replay in and
/// out of order, stealing or redirecting a reward, front-running, mining before the start, moving the
/// pool or setting a booster without the role.
contract MiningAttackTest is Test {
    OysBioMining internal m;
    address internal constant ADMIN = address(0xA11CE);
    address internal constant GUARDIAN = address(0x6A2D);
    address internal constant THIEF = address(0xBAD);

    function _seed() internal {
        uint256 n = block.number;
        for (uint256 b = n > 256 ? n - 256 : 0; b < n; b++) vm.setBlockhash(b, keccak256(abi.encode("oys", b)));
    }

    function _config(uint256 start) internal pure returns (OysBioMining.Config memory) {
        return OysBioMining.Config({
            startBlock: start,
            epochBlocks: 10,
            targetPerEpoch: 5,
            maxPerEpoch: 10,
            initialTarget: type(uint256).max / 64,
            maxTarget: type(uint256).max / 8,
            baseReward: 1 ether,
            durationEpochs: 1000,
            maxRelayFeeBps: 1000,
            maxBoostBps: 30_000,
            freeDailyCap: 0
        });
    }

    function setUp() public {
        vm.roll(1000);
        m = new OysBioMining{value: 1000 ether}(ADMIN, GUARDIAN, _config(0));
        vm.roll(1002);
        _seed();
    }

    function _find(uint256 e, address who, address rel, uint16 fee, uint256 salt) internal view returns (uint256 nonce) {
        bytes32 ch = m.challengeOf(e);
        (,, uint256 t,,,) = m.work();
        for (uint256 i;; i++) {
            nonce = uint256(keccak256(abi.encode(salt, i)));
            if (uint256(m.hashOf(ch, who, rel, fee, nonce)) <= t) return nonce;
        }
    }

    struct Sol {
        uint256 e;
        address who;
        uint256 nonce;
    }

    /// Every accepted solution is replayed after every later step, also solutions for the previous epoch
    /// accepted after newer ones (out of order in the replay queue): no replay is ever paid.
    Sol[] internal _sols;
    uint256 internal _refusedAsReplay;

    function _mineOne(uint256 step) internal {
        _seed();
        (uint256 e,,,,,) = m.work();
        uint256 ee = (step % 3 == 1 && e > 0) ? e - 1 : e;
        address who = address(uint160(0x1000 + step));
        uint256 nonce = _find(ee, who, address(0), 0, step);
        try m.submit(ee, who, address(0), 0, nonce) {
            _sols.push(Sol(ee, who, nonce));
        } catch {}
    }

    function _replayAll() internal {
        for (uint256 i; i < _sols.length; i++) {
            Sol memory x = _sols[i];
            uint256 before = x.who.balance;
            (bool ok, bytes memory ret) = address(m).call(abi.encodeCall(m.submit, (x.e, x.who, address(0), 0, x.nonce)));
            assertFalse(ok, "a replay was accepted");
            assertEq(x.who.balance, before);
            if (ret.length >= 4 && bytes4(ret) == OysBioMining.AlreadySubmitted.selector) _refusedAsReplay++;
        }
    }

    function test_replayNeverPaid() public {
        for (uint256 step; step < 60; step++) {
            _mineOne(step);
            _replayAll();
            vm.roll(block.number + (step % 4 == 0 ? 7 : 3));
        }
        assertGt(_sols.length, 30, "the test really mined");
        assertGt(_refusedAsReplay, 30, "the replay check itself was exercised");
        assertEq(m.totalSolutions(), _sols.length);
    }

    /// A solution found for a miner cannot be redirected to another beneficiary or to a fee for someone
    /// else, and a front-runner who sends it first only pays the gas: the reward goes to the miner.
    function test_rewardCannotBeStolen() public {
        (uint256 e, bytes32 ch, uint256 t,,,) = m.work();
        address miner = address(0xA1A1);
        uint256 nonce = _find(e, miner, address(0), 0, 77);
        if (uint256(m.hashOf(ch, THIEF, address(0), 0, nonce)) > t) {
            vm.expectRevert();
            m.submit(e, THIEF, address(0), 0, nonce);
        }
        if (uint256(m.hashOf(ch, miner, THIEF, 1000, nonce)) > t) {
            vm.expectRevert();
            m.submit(e, miner, THIEF, 1000, nonce);
        }
        uint256 thiefBefore = THIEF.balance;
        vm.prank(THIEF);
        m.submit(e, miner, address(0), 0, nonce);
        assertEq(miner.balance, 1 ether);
        assertEq(THIEF.balance, thiefBefore);
    }

    function test_poolMovesOnlyByAdminWhenPaused() public {
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotAdmin.selector, THIEF));
        m.withdraw(payable(THIEF), 1);
        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotAdmin.selector, GUARDIAN));
        m.withdraw(payable(GUARDIAN), 1);
        vm.prank(ADMIN);
        vm.expectRevert(OysBioMining.NotPaused.selector);
        m.withdraw(payable(ADMIN), 1);
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotGuardian.selector, THIEF));
        m.pause();
        vm.prank(GUARDIAN);
        m.pause();
        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotAdmin.selector, GUARDIAN));
        m.unpause();
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotAdmin.selector, THIEF));
        m.transferAdmin(THIEF);
        vm.prank(ADMIN);
        m.withdraw(payable(ADMIN), 1 ether);
        assertEq(ADMIN.balance, 1 ether);
    }

    /// A round never pays more than its cap, however many valid solutions arrive.
    function test_roundNeverPaysMoreThanItsCap() public {
        (uint256 e,,,,,) = m.work();
        for (uint256 i; i < 10; i++) {
            address who = address(uint160(0x3000 + i));
            m.submit(e, who, address(0), 0, _find(e, who, address(0), 0, 900 + i));
        }
        address late = address(0x3999);
        uint256 nonce = _find(e, late, address(0), 0, 999);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.EpochFull.selector, e));
        m.submit(e, late, address(0), 0, nonce);
        assertEq(m.epochWeight(), 10 * 10_000);
        assertEq(m.totalPaid(), 10 ether);
    }

    /// Free mining (no booster): at most 2 OYS per address per UTC day, a relay fee does not stretch it,
    /// the next day starts again, and a booster lifts the limit.
    function test_freeDailyCap() public {
        OysBioMining.Config memory c = _config(0);
        c.freeDailyCap = 2 ether;
        OysBioMining capped = new OysBioMining{value: 100 ether}(ADMIN, GUARDIAN, c);
        OysBioMining keep = m;
        m = capped;
        vm.roll(block.number + 2);
        _seed();
        (uint256 e,,,,,) = m.work();
        address miner = address(0xC0FE);
        m.submit(e, miner, address(0xFEE), 1000, _find(e, miner, address(0xFEE), 1000, 1));
        m.submit(e, miner, address(0), 0, _find(e, miner, address(0), 0, 2));
        assertEq(m.freeLeftToday(miner), 0);
        uint256 n3 = _find(e, miner, address(0), 0, 3);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.DailyLimit.selector, miner, 2 ether));
        m.submit(e, miner, address(0), 0, n3);
        // The next UTC day the free limit starts again.
        vm.warp(block.timestamp + 1 days);
        assertEq(m.freeLeftToday(miner), 2 ether);
        m.submit(e, miner, address(0), 0, n3);
        uint256 n4 = _find(e, miner, address(0), 0, 4);
        uint256 n5 = _find(e, miner, address(0), 0, 5);
        m.submit(e, miner, address(0), 0, n4);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.DailyLimit.selector, miner, 2 ether));
        m.submit(e, miner, address(0), 0, n5);
        // A booster lifts the limit and multiplies the reward.
        vm.prank(ADMIN);
        m.setBooster(address(this));
        m.setBoost(miner, 15_000, block.number + 1000);
        assertEq(m.freeLeftToday(miner), type(uint256).max);
        uint256 before = miner.balance;
        m.submit(e, miner, address(0), 0, n5);
        assertEq(miner.balance - before, 1.5 ether);
        m = keep;
    }

    function test_noBoosterWithoutTheShop() public {
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotBooster.selector, THIEF));
        m.setBoost(THIEF, 30_000, block.number + 100);
        assertEq(m.boostOf(THIEF), 10_000);
    }

    function test_nothingBeforeTheStartBlock() public {
        OysBioMining later = new OysBioMining(ADMIN, GUARDIAN, _config(block.number + 500));
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotStarted.selector, block.number + 500));
        later.work();
        vm.expectRevert(abi.encodeWithSelector(OysBioMining.NotStarted.selector, block.number + 500));
        later.submit(0, address(0xA1A1), address(0), 0, 1);
    }
}

/// Attacks on validator staking: leaving before the lock, rewards without activation or from stakes,
/// roles, and the two griefing cases recorded in the audit (signer squatting, operator list growth).
contract ValidatorStakingAttackTest is Test {
    OysBioValidatorStaking internal s;
    address internal constant ADMIN = address(0xA11CE);
    address internal constant REGISTRAR = address(0x5AFE);
    address internal constant GUARDIAN = address(0x6A2D);
    address internal constant TREASURY = address(0x7EA5);
    address internal constant OP = address(0x0901);
    address internal constant THIEF = address(0xBAD);
    uint256 internal constant BOND = 1_000_000 ether;

    function setUp() public {
        uint256[] memory d = new uint256[](3);
        uint256[] memory r = new uint256[](3);
        (d[0], d[1], d[2]) = (182 days, 365 days, 1095 days);
        (r[0], r[1], r[2]) = (1500, 1700, 2000);
        s = new OysBioValidatorStaking(ADMIN, REGISTRAR, GUARDIAN, TREASURY, BOND, 10, 21 days, BOND, d, r);
    }

    function _activeOp() internal {
        vm.deal(OP, BOND);
        vm.prank(OP);
        s.register{value: BOND}(address(0x5160), "op", 0);
        vm.prank(REGISTRAR);
        s.activate(OP);
    }

    function test_noExitBeforeTheLockAndNoRewardFromStakes() public {
        _activeOp();
        vm.warp(block.timestamp + 30 days);
        vm.prank(OP);
        vm.expectRevert();
        s.requestExit();
        // Rewards are owed but the pool is empty: a claim cannot touch the stake.
        vm.prank(OP);
        vm.expectRevert();
        s.claim();
        assertEq(address(s).balance, BOND);
        assertEq(s.totalLocked(), BOND);
    }

    /// Leaving takes the unbonding period after the lock: the stake cannot come out earlier.
    function test_noWithdrawBeforeUnbonding() public {
        _activeOp();
        vm.warp(block.timestamp + 182 days);
        vm.prank(OP);
        s.requestExit();
        uint256 unlock = block.timestamp + 21 days;
        vm.prank(OP);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.StillLocked.selector, unlock));
        s.withdraw();
        vm.warp(unlock);
        vm.prank(OP);
        s.withdraw();
        assertEq(OP.balance, BOND);
    }

    /// A jailed validator earns nothing for the time it is jailed.
    function test_jailedEarnsNothing() public {
        _activeOp();
        vm.warp(block.timestamp + 10 days);
        vm.prank(GUARDIAN);
        s.jail(OP, "offline");
        (, uint256 atJail) = s.validator(OP);
        vm.warp(block.timestamp + 100 days);
        (, uint256 later) = s.validator(OP);
        assertEq(later, atJail);
        assertEq(atJail, (BOND * 1500 * 10 days) / (10_000 * uint256(365 days)));
    }

    /// The admin can withdraw the reward pool only, never the stakes behind it.
    function test_poolWithdrawalNeverReachesStakes() public {
        _activeOp();
        vm.deal(address(this), 10 ether);
        (bool ok,) = address(s).call{value: 10 ether}("");
        assertTrue(ok);
        vm.prank(ADMIN);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.AmountTooHigh.selector, 11 ether, 10 ether));
        s.withdrawRewardPool(ADMIN, 11 ether);
        vm.prank(ADMIN);
        s.withdrawRewardPool(ADMIN, 10 ether);
        assertEq(address(s).balance, BOND);
    }

    /// A validator cannot shorten its lock by relocking to a shorter term.
    function test_noShorterRelock() public {
        vm.deal(OP, BOND);
        vm.prank(OP);
        s.register{value: BOND}(address(0x5163), "op", 2);
        vm.prank(REGISTRAR);
        s.activate(OP);
        uint256 lockUntil = block.timestamp + 1095 days;
        vm.prank(OP);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.ShorterLock.selector, block.timestamp + 182 days, lockUntil));
        s.relock(0);
        vm.warp(block.timestamp + 200 days);
        vm.prank(OP);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.StillLocked.selector, lockUntil));
        s.requestExit();
    }

    function test_rolesHold() public {
        vm.deal(THIEF, BOND);
        vm.prank(THIEF);
        s.register{value: BOND}(address(0x5161), "thief", 0);
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.NotRegistrar.selector, THIEF));
        s.activate(THIEF);
        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.NotRegistrar.selector, GUARDIAN));
        s.activate(THIEF);
        vm.prank(REGISTRAR);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.NotAdmin.selector, REGISTRAR));
        s.slash(THIEF, 1, "no");
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.NotAdmin.selector, THIEF));
        s.withdrawRewardPool(THIEF, 0);
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.NotAdmin.selector, THIEF));
        s.setTermApr(0, 5000);
    }

    /// Recorded griefing (OYS-126): a bonded stranger can register another operator's signing key; after
    /// a rejection the key stays taken until the stranger withdraws. Nothing is stolen; the operator
    /// can use a new key, and the stranger's bond is locked meanwhile.
    function test_signerSquatOnlyDelays() public {
        address victimKey = address(0x5162);
        vm.deal(THIEF, BOND);
        vm.prank(THIEF);
        s.register{value: BOND}(victimKey, "squat", 0);
        vm.prank(REGISTRAR);
        s.reject(THIEF, "not the key owner");
        vm.deal(OP, BOND);
        vm.prank(OP);
        vm.expectRevert(abi.encodeWithSelector(OysBioValidatorStaking.SignerTaken.selector, victimKey, THIEF));
        s.register{value: BOND}(victimKey, "real", 0);
        vm.prank(THIEF);
        s.withdraw();
        vm.prank(OP);
        s.register{value: BOND}(victimKey, "real", 0);
    }

    /// Recorded griefing (OYS-127): registering and leaving at once from fresh addresses grows the
    /// operator list that the views read; the state-changing functions never loop over it.
    function test_operatorListGrowthTouchesOnlyViews() public {
        for (uint256 i; i < 40; i++) {
            address a = address(uint160(0x10000 + i));
            vm.deal(a, BOND);
            vm.startPrank(a);
            s.register{value: BOND}(address(uint160(0x20000 + i)), "x", 0);
            s.requestExit();
            s.withdraw();
            vm.stopPrank();
        }
        assertEq(s.operators().length, 40);
        assertEq(s.totalLocked(), 0);
        _activeOp();
        vm.prank(ADMIN);
        s.setTermApr(0, 1600); // loops over active validators only
        assertEq(s.activeCount(), 1);
    }
}

/// Attacks on Stake & earn: rounding by stake/unstake loops, claiming more than one's own rewards,
/// leaving before the lock, opening without the timelock, and what the pool owner can and cannot take.
contract HolderStakingAttackTest is Test {
    OysBioHolderStaking internal s;
    address internal constant ADMIN = address(0xA11CE);
    address internal constant GUARDIAN = address(0x6A2D);
    address internal constant ALICE = address(0xA71CE);
    address internal constant BOB = address(0xB0B);
    address internal constant THIEF = address(0xBAD);

    function setUp() public {
        uint64[] memory locks = new uint64[](5);
        uint16[] memory aprs = new uint16[](5);
        (locks[0], locks[1], locks[2], locks[3], locks[4]) = (0, 90 days, 180 days, 365 days, 730 days);
        (aprs[0], aprs[1], aprs[2], aprs[3], aprs[4]) = (500, 600, 800, 1000, 1200);
        s = new OysBioHolderStaking(ADMIN, GUARDIAN, 100 ether, 8_000_000 ether, locks, aprs);
        vm.deal(address(this), 1000 ether);
        (bool ok,) = address(s).call{value: 1000 ether}("");
        assertTrue(ok);
    }

    /// Staking and unstaking every second never earns more than holding the stake the whole time.
    function test_loopsEarnNoMoreThanHolding() public {
        vm.deal(THIEF, 10_000 ether);
        uint256 start = THIEF.balance;
        for (uint256 i; i < 200; i++) {
            vm.prank(THIEF);
            uint256 id = s.stake{value: 10_000 ether}(0);
            vm.warp(block.timestamp + 1);
            vm.prank(THIEF);
            s.unstake(id);
        }
        uint256 gained = THIEF.balance - start;
        uint256 amount = 10_000 ether;
        uint256 holding = (amount * 500 * 200) / (10_000 * uint256(365 days));
        assertLe(gained, holding);
    }

    /// With a short pool a staker takes at most their own earned rewards; the rest stays owed to others.
    function test_claimTakesOnlyOwnRewards() public {
        vm.deal(ALICE, 1_000_000 ether);
        vm.deal(THIEF, 1_000_000 ether);
        vm.prank(ALICE);
        s.stake{value: 1_000_000 ether}(0);
        vm.prank(THIEF);
        uint256 tid = s.stake{value: 1_000_000 ether}(0);
        vm.warp(block.timestamp + 365 days); // each earned 50,000 > pool 1,000
        uint256 before = THIEF.balance;
        vm.prank(THIEF);
        s.claim(tid);
        assertEq(THIEF.balance - before, 1000 ether, "only what the pool holds");
        assertEq(address(s).balance, s.totalStaked(), "stakes still fully covered");
        // The thief cannot claim a position id of someone else: ids are per account.
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.NoPosition.selector, 1));
        s.claim(1);
        // Alice keeps her rewards owed and is paid once the pool is funded.
        (, uint256[] memory pending) = s.positionsOf(ALICE);
        assertEq(pending[0], 50_000 ether);
        vm.deal(address(this), 50_000 ether);
        (bool ok,) = address(s).call{value: 50_000 ether}("");
        assertTrue(ok);
        vm.prank(ALICE);
        s.claim(0);
        assertEq(ALICE.balance, 50_000 ether);
    }

    function test_noUnstakeBeforeTheLockEvenWithSlotReuse() public {
        vm.deal(ALICE, 300 ether);
        vm.startPrank(ALICE);
        uint256 flex = s.stake{value: 100 ether}(0);
        uint256 year = s.stake{value: 100 ether}(3);
        s.unstake(flex);
        uint256 reused = s.stake{value: 100 ether}(0); // takes the closed flexible slot, not the locked one
        vm.expectRevert();
        s.unstake(year);
        vm.stopPrank();
        assertEq(reused, flex);
    }

    function test_onlyTheTimelockOpensAndMovesThePool() public {
        vm.prank(GUARDIAN);
        s.pause();
        vm.deal(ALICE, 100 ether);
        vm.prank(ALICE);
        vm.expectRevert(OysBioHolderStaking.EnforcedPause.selector);
        s.stake{value: 100 ether}(0);
        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.NotAdmin.selector, GUARDIAN));
        s.unpause();
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.NotAdmin.selector, THIEF));
        s.withdrawRewardPool(payable(THIEF), 1);
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.NotAdmin.selector, THIEF));
        s.transferAdmin(THIEF);
        vm.prank(THIEF);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.NotAdmin.selector, THIEF));
        s.setPlan(0, 3000, true);
        vm.prank(ADMIN);
        s.unpause();
        vm.prank(ALICE);
        s.stake{value: 100 ether}(0);
    }

    /// Recorded (OYS-128): the admin (48-hour timelock) can withdraw pool money that stakers earned but
    /// have not booked yet with a claim. Booked rewards and stakes are never reachable; the earned part
    /// stays owed and is paid when the pool is funded again.
    function test_adminWithdrawLeavesStakesAndBookedRewards() public {
        vm.deal(ALICE, 100_000 ether);
        vm.prank(ALICE);
        s.stake{value: 100_000 ether}(0);
        vm.warp(block.timestamp + 365 days); // earned 5,000 > pool 1,000, nothing booked yet
        vm.prank(ADMIN);
        s.withdrawRewardPool(payable(ADMIN), 1000 ether);
        assertEq(address(s).balance, 100_000 ether, "stake untouched");
        vm.prank(ALICE);
        s.claim(0);
        assertEq(s.totalOwed(), 5000 ether, "earned rewards stay owed");
        // New pool money first covers the booked rewards: the admin cannot take it back.
        vm.deal(address(this), 2000 ether);
        (bool ok,) = address(s).call{value: 2000 ether}("");
        assertTrue(ok);
        vm.prank(ADMIN);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.NotEnoughPool.selector, 1, 0));
        s.withdrawRewardPool(payable(ADMIN), 1);
        vm.prank(ALICE);
        s.unstake(0);
        assertEq(ALICE.balance, 102_000 ether);
        assertEq(s.totalOwed(), 3000 ether);
    }

    /// Ending the program needs 30 days of notice and can never cut a running lock short.
    function test_endNeedsNoticeAndRespectsLocks() public {
        vm.prank(ADMIN);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.BadConfig.selector, "end"));
        s.setRewardsEnd(block.timestamp + 29 days);
        vm.deal(ALICE, 100 ether);
        vm.prank(ALICE);
        s.stake{value: 100 ether}(3);
        vm.prank(ADMIN);
        vm.expectRevert(abi.encodeWithSelector(OysBioHolderStaking.BadConfig.selector, "end"));
        s.setRewardsEnd(block.timestamp + 60 days);
        vm.prank(ADMIN);
        s.setRewardsEnd(block.timestamp + 366 days);
        assertEq(s.rewardsEnd(), block.timestamp + 366 days);
    }

    receive() external payable {}
}
