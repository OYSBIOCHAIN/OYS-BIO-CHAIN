// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioMining} from "oysbio/OysBioMining.sol";

/// Drives the mining contract through random mining and random block gaps.
contract MiningHandler is Test {
    OysBioMining public m;
    uint256 public funded;
    uint256 public solutions;
    uint256 public maxRecords;

    constructor(OysBioMining m_, uint256 funded_) {
        m = m_;
        funded = funded_;
    }

    function _seed() internal {
        // Foundry has no history for rolled blocks: give every block in the BLOCKHASH window a hash.
        uint256 n = block.number;
        for (uint256 b = n > 256 ? n - 256 : 0; b < n; b++) vm.setBlockhash(b, keccak256(abi.encode("oysbio", b)));
    }

    function advance(uint256 blocks) external {
        blocks = bound(blocks, 1, 400);
        vm.roll(block.number + blocks);
    }

    /// The handler is also the booster: gives one of its miners a random booster.
    function boost(uint256 salt, uint256 bps, uint256 blocks) external {
        address who = address(uint160(uint256(keccak256(abi.encode(salt % 16))) | 1));
        m.setBoost(who, bound(bps, 10_000, m.maxBoostBps()), block.number + bound(blocks, 0, 500));
    }

    function mine(uint256 salt, uint16 feeBps, bool previous) external {
        _seed();
        (uint256 e, bytes32 challenge, uint256 target,,,) = m.work();
        if (previous && e > 0) {
            e -= 1;
            challenge = m.challengeOf(e);
        }
        address who = address(uint160(uint256(keccak256(abi.encode(salt % 16))) | 1));
        address relayer = feeBps % 2 == 0 ? address(0) : address(0xFEE);
        uint16 fee = relayer == address(0) ? 0 : uint16(bound(feeBps, 0, m.maxRelayFeeBps()));
        for (uint256 i; i < 64; i++) {
            uint256 nonce = uint256(keccak256(abi.encode(salt, i)));
            if (uint256(m.hashOf(challenge, who, relayer, fee, nonce)) > target) continue;
            try m.submit(e, who, relayer, fee, nonce) {
                solutions++;
            } catch {}
            break;
        }
        uint256 r = m.replayRecords();
        if (r > maxRecords) maxRecords = r;
    }
}

contract MiningTest is Test {
    uint256 constant FUND = 1_000_000 ether;

    function _config(uint256 epochBlocks, uint256 perEpoch, uint256 cap, uint256 maxTarget, uint256 initialTarget)
        internal
        pure
        returns (OysBioMining.Config memory c)
    {
        c = OysBioMining.Config({
            startBlock: 0,
            epochBlocks: epochBlocks,
            targetPerEpoch: perEpoch,
            maxPerEpoch: cap,
            initialTarget: initialTarget,
            maxTarget: maxTarget,
            baseReward: 1 ether,
            durationEpochs: 150,
            maxRelayFeeBps: 1000,
            maxBoostBps: 30_000,
            freeDailyCap: 0
        });
    }

    OysBioMining internal m;
    MiningHandler internal h;

    function setUp() public {
        vm.roll(1000);
        uint256 maxT = type(uint256).max / 4;
        m = new OysBioMining{value: FUND}(address(this), address(0xBEEF), _config(10, 3, 6, maxT, maxT / 8));
        h = new MiningHandler(m, FUND);
        m.setBooster(address(h));
        targetContract(address(h));
    }

    function invariant_targetStaysInRange() public view {
        uint256 t = m.target();
        assertGe(t, 1);
        assertLe(t, m.maxTarget());
    }

    function invariant_epochNeverPaysMoreThanTheCap() public view {
        assertLe(m.epochWeight(), m.maxPerEpoch() * m.ONE());
        assertLe(m.epochSolutions(), m.maxPerEpoch());
    }

    /// What was paid never exceeds the weight cap of the epochs that have passed, boosters included.
    function invariant_paidWithinTheSchedule() public view {
        if (m.totalSolutions() == 0) return;
        uint256 epochsSoFar = (block.number - m.startBlock()) / m.epochBlocks() + 1;
        assertLe(m.totalPaid(), epochsSoFar * m.maxPerEpoch() * m.baseReward());
    }

    function invariant_moneyIsConserved() public view {
        assertEq(address(m).balance + m.totalPaid(), FUND);
        assertEq(m.totalSolutions(), h.solutions());
    }

    function invariant_replayRecordsStayBounded() public view {
        assertLe(h.maxRecords(), 4 * m.maxPerEpoch());
    }

    /// The handler really mines (so the invariants are not vacuous) and old records are deleted.
    function test_handlerMinesAndForgets() public {
        for (uint256 i; i < 120; i++) {
            h.mine(i, uint16(i), i % 7 == 0);
            if (i % 5 == 4) h.advance(7);
        }
        assertGt(h.solutions(), 40);
        assertEq(m.totalSolutions(), h.solutions());
        assertLe(m.replayRecords(), 2 * m.maxPerEpoch());
    }

    function testFuzz_hashOfIsEncodePacked(bytes32 c, address b, address f, uint16 fee, uint256 nonce) public view {
        assertEq(m.hashOf(c, b, f, fee, nonce), keccak256(abi.encodePacked(c, b, f, fee, nonce)));
    }

    function testFuzz_rewardFixedUntilTheEnd(uint256 e) public view {
        e = bound(e, 0, 1000);
        assertEq(m.rewardOf(e), e >= 150 ? 0 : 1 ether);
        assertEq(m.scheduledTotal(), 150 * 3 * 1 ether);
    }

    /// One step of the retarget never moves the target by more than 4x and never leaves [1, max].
    function testFuzz_retargetStep(uint8 solvedRaw, uint8 gapRaw, uint256 salt) public {
        uint256 maxT = type(uint256).max / 4;
        OysBioMining x = new OysBioMining{value: 1000 ether}(address(this), address(0xBEEF), _config(10, 3, 12, maxT, maxT / 64));
        MiningHandler hx = new MiningHandler(x, 1000 ether);
        uint256 solved = bound(solvedRaw, 1, 12);
        for (uint256 i; i < solved; i++) hx.mine(uint256(keccak256(abi.encode(salt, i))), 0, false);
        uint256 before = x.target();
        vm.roll(block.number + 10 * (1 + bound(gapRaw, 0, 6)));
        for (uint256 b = block.number - 256; b < block.number; b++) vm.setBlockhash(b, keccak256(abi.encode("oysbio", b)));
        (,, uint256 after_,,,) = x.work();
        assertLe(after_, before * 4 > maxT ? maxT : before * 4);
        assertGe(after_, before / 4);
        assertGe(after_, 1);
    }
}
