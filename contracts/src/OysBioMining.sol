// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Math} from "oz54/utils/math/Math.sol";
import {OysBioGhaiShare} from "./OysBioGhaiShare.sol";

/// @title OysBio proof-of-work mining
/// @notice Pays native OYS from a funded pool to whoever finds a hash at or below the current
/// target. Over time a miner earns in proportion to the hash rate of their device. Mining does not
/// touch consensus: blocks are still sealed by the validators; this contract only hands out rewards.
///
/// A solution is a nonce such that
///     keccak256(abi.encodePacked(challenge, beneficiary, feeRecipient, feeBps, nonce)) <= target
/// where the challenge changes every epoch and comes from a block hash, so work cannot be done in
/// advance. The beneficiary, the relayer that may take a fee and the fee itself are part of the
/// hash, so nobody who sees a solution can redirect its reward. Anyone may submit a solution (the
/// OysBio explorer runs a relayer so that miners need no gas money).
///
/// The pool is spent evenly over a fixed period (`durationEpochs`): every solution pays the same
/// `baseReward` (times the miner's booster, if any), and the difficulty adjusts every epoch so that
/// the paid weight per epoch stays at `targetPerEpoch` solutions however many miners join. More
/// miners make solutions harder, not the pool emptier. An epoch never pays more than
/// `maxPerEpoch` solutions' weight, and mining ends for good after `durationEpochs` epochs; what is
/// left then goes back to the admin (the timelock).
///
/// Free mining (no booster) pays one address at most `freeDailyCap` per day (UTC day of the block
/// time), whatever its device: more needs a booster. Mining runs until the pool is empty when
/// `durationEpochs` is set far ahead.
///
/// A booster (set by the booster shop) multiplies the reward of its holder's own solutions for a
/// while. Boosted solutions count with their weight in the difficulty rule, so boosters shift
/// rewards between miners and never raise what the pool pays per epoch. A booster earns nothing
/// without mining.
///
/// A quarter of every reward goes to the GHAI pool (OysBioGhaiShare). It is taken from the whole reward first; the relayer's
/// fee is a part of what is left, so a miner who names a second address of their own as the relayer saves nothing.
/// `baseReward`, `freeDailyCap`, the schedule and `totalPaid` count the whole reward; `minedBy` and the event `Mined` show
/// what the miner and the relayer received.
contract OysBioMining is OysBioGhaiShare {
    string public constant VERSION = "1.3.0";

    /// @dev A solution may still use the previous epoch's challenge, so the seed block of that
    /// epoch must stay inside the 256-block BLOCKHASH window: 2 * 120 + 1 < 256.
    uint256 public constant MAX_EPOCH_BLOCKS = 120;
    uint256 public constant MIN_EPOCH_BLOCKS = 10;
    uint256 public constant MAX_FEE_BPS = 2000;
    uint256 public constant MAX_STEP = 4;
    uint256 public constant ONE = 10_000; // weight of one unboosted solution, in basis points
    uint256 public constant MAX_BOOST_LIMIT = 50_000; // 5x, the most any deployment may allow
    /// @dev Each solution deletes up to this many records of solutions that can no longer be
    /// replayed, so the contract's storage does not grow with every solution ever found.
    uint256 private constant FORGET_PER_SOLUTION = 2;

    struct Config {
        uint256 startBlock; // 0 = the deployment block
        uint256 epochBlocks;
        uint256 targetPerEpoch;
        uint256 maxPerEpoch;
        uint256 initialTarget;
        uint256 maxTarget; // the easiest target allowed
        uint256 baseReward; // wei per unboosted solution
        uint256 durationEpochs; // mining ends after this many epochs
        uint256 maxRelayFeeBps;
        uint256 maxBoostBps; // highest booster multiplier, in basis points (10000 = 1x)
        uint256 freeDailyCap; // most an address without a booster earns per UTC day, in wei (0 = no limit)
    }

    struct FreeDay {
        uint64 day; // UTC day number (block time / 1 day)
        uint192 amount; // paid to the address without a booster on that day
    }

    struct Boost {
        uint32 bps;
        uint64 until; // first block in which the booster no longer applies
    }

    uint256 public immutable startBlock;
    uint256 public immutable epochBlocks;
    uint256 public immutable targetPerEpoch;
    uint256 public immutable maxPerEpoch;
    uint256 public immutable maxTarget;
    uint256 public immutable baseReward;
    uint256 public immutable durationEpochs;
    uint256 public immutable maxRelayFeeBps;
    uint256 public immutable maxBoostBps;
    uint256 public immutable freeDailyCap;

    address public admin;
    address public guardian;
    address public booster;
    bool public paused;

    /// @notice Target of the epoch in `epoch`; a later epoch starts from it after a retarget.
    uint256 public target;
    /// @notice The last epoch in which a solution was accepted.
    uint256 public epoch;
    uint256 public epochSolutions;
    /// @notice Weight paid in `epoch`, in basis points of an unboosted solution.
    uint256 public epochWeight;
    /// @notice Block in which `epoch` had no room left for another solution (0 if it did not).
    uint256 public epochFullAt;
    uint256 public totalSolutions;
    /// @notice Whole rewards paid: what miners and relayers received and the part of GHAI.
    uint256 public totalPaid;
    mapping(address => uint256) public minedBy;
    mapping(address => uint256) public solutionsBy;
    mapping(address => Boost) public boosts;
    mapping(address => FreeDay) private _free;

    mapping(bytes32 => uint256) private _usedIn; // digest => epoch of its challenge + 1
    mapping(uint256 => bytes32) private _queue;
    uint256 private _head;
    uint256 private _tail;

    event Mined(
        uint256 indexed epoch,
        address indexed beneficiary,
        address indexed feeRecipient,
        uint256 reward,
        uint256 fee,
        bytes32 digest,
        uint256 target,
        uint256 boostBps
    );
    event Retarget(uint256 indexed epoch, uint256 oldTarget, uint256 newTarget, uint256 weight);
    event BoostSet(address indexed account, uint256 bps, uint256 until);
    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event AdminChanged(address indexed previousAdmin, address indexed newAdmin);
    event GuardianChanged(address indexed previousGuardian, address indexed newGuardian);
    event BoosterChanged(address indexed previousBooster, address indexed newBooster);

    error ZeroAddress();
    error BadConfig(string what);
    error NotStarted(uint256 startBlock);
    error ChallengeUnavailable(uint256 epoch);
    error StaleEpoch(uint256 epoch, uint256 current);
    error AboveTarget(bytes32 digest, uint256 target);
    error AlreadySubmitted(bytes32 digest);
    error EpochFull(uint256 epoch);
    error MiningEnded(uint256 lastEpoch);
    error PoolEmpty();
    error NotEnoughPool(uint256 requested, uint256 available);
    error FeeTooHigh(uint256 feeBps, uint256 max);
    error FeeWithoutRecipient();
    error PaymentFailed(address to);
    error EnforcedPause();
    error NotPaused();
    error NotAdmin(address caller);
    error NotGuardian(address caller);
    error NotBooster(address caller);
    error BadBoost(uint256 bps, uint256 until);
    error DailyLimit(address account, uint256 cap);

    constructor(address admin_, address guardian_, Config memory c, address ghaiPool_) payable OysBioGhaiShare(ghaiPool_) {
        if (admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        uint256 start = c.startBlock == 0 ? block.number : c.startBlock;
        if (start < block.number) revert BadConfig("startBlock");
        if (c.epochBlocks < MIN_EPOCH_BLOCKS || c.epochBlocks > MAX_EPOCH_BLOCKS) revert BadConfig("epochBlocks");
        if (c.targetPerEpoch == 0 || c.targetPerEpoch > 10_000) revert BadConfig("targetPerEpoch");
        if (c.maxPerEpoch < c.targetPerEpoch || c.maxPerEpoch > 10_000) revert BadConfig("maxPerEpoch");
        if (c.maxTarget == 0 || c.maxTarget > type(uint256).max / MAX_STEP) revert BadConfig("maxTarget");
        if (c.initialTarget == 0 || c.initialTarget > c.maxTarget) revert BadConfig("initialTarget");
        if (c.baseReward == 0 || c.baseReward > 1e30) revert BadConfig("baseReward");
        if (c.durationEpochs == 0 || c.durationEpochs > 100_000_000) revert BadConfig("durationEpochs");
        if (c.maxRelayFeeBps > MAX_FEE_BPS) revert BadConfig("maxRelayFeeBps");
        if (c.maxBoostBps < ONE || c.maxBoostBps > MAX_BOOST_LIMIT) revert BadConfig("maxBoostBps");
        if (c.freeDailyCap != 0 && c.freeDailyCap < c.baseReward) revert BadConfig("freeDailyCap");
        startBlock = start;
        epochBlocks = c.epochBlocks;
        targetPerEpoch = c.targetPerEpoch;
        maxPerEpoch = c.maxPerEpoch;
        maxTarget = c.maxTarget;
        baseReward = c.baseReward;
        durationEpochs = c.durationEpochs;
        maxRelayFeeBps = c.maxRelayFeeBps;
        maxBoostBps = c.maxBoostBps;
        freeDailyCap = c.freeDailyCap;
        target = c.initialTarget;
        admin = admin_;
        guardian = guardian_;
        emit AdminChanged(address(0), admin_);
        emit GuardianChanged(address(0), guardian_);
        if (msg.value != 0) emit Funded(msg.sender, msg.value);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    // ---------------------------------------------------------------- views for miners

    function currentEpoch() public view returns (uint256) {
        if (block.number < startBlock) revert NotStarted(startBlock);
        return (block.number - startBlock) / epochBlocks;
    }

    /// @notice The challenge of epoch `e`, available from its first block until 256 blocks later.
    function challengeOf(uint256 e) public view returns (bytes32) {
        uint256 seedBlock = startBlock + e * epochBlocks - 1;
        bytes32 seed = seedBlock < block.number ? blockhash(seedBlock) : bytes32(0);
        if (seed == bytes32(0)) revert ChallengeUnavailable(e);
        return keccak256(abi.encode(seed, address(this), block.chainid, e));
    }

    function hashOf(bytes32 challenge, address beneficiary, address feeRecipient, uint16 feeBps, uint256 nonce)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(challenge, beneficiary, feeRecipient, feeBps, nonce));
    }

    /// @notice Reward of one unboosted solution in epoch `e` before the pool limit (0 after the end).
    function rewardOf(uint256 e) public view returns (uint256) {
        return e >= durationEpochs ? 0 : baseReward;
    }

    /// @notice Booster multiplier of `account` now, in basis points (10000 = no booster).
    function boostOf(address account) public view returns (uint256) {
        Boost memory b = boosts[account];
        return block.number < b.until ? b.bps : ONE;
    }

    /// @notice What `account` may still earn today without a booster (type(uint256).max: no limit now).
    function freeLeftToday(address account) public view returns (uint256) {
        if (freeDailyCap == 0 || boostOf(account) != ONE) return type(uint256).max;
        FreeDay memory f = _free[account];
        uint256 used = f.day == block.timestamp / 1 days ? f.amount : 0;
        return used >= freeDailyCap ? 0 : freeDailyCap - used;
    }

    /// @notice OYS available for rewards: the balance without what is already owed to the GHAI pool.
    function rewardPool() public view returns (uint256) {
        return address(this).balance - ghaiOwed;
    }

    /// @notice What one solution of `account` pays now, with its booster and as far as the pool allows: the whole reward, the
    /// part of the account (a relayer's fee comes out of it) and the part of GHAI.
    function rewardFor(address account) external view returns (uint256 reward, uint256 toAccount, uint256 toGhai) {
        reward = Math.min((rewardOf(currentEpoch()) * boostOf(account)) / ONE, rewardPool());
        (toAccount, toGhai) = splitReward(reward);
    }

    /// @notice First block after mining has ended.
    function endBlock() public view returns (uint256) {
        return startBlock + durationEpochs * epochBlocks;
    }

    /// @notice What the pool pays over the whole period if every epoch pays its target weight.
    function scheduledTotal() external view returns (uint256) {
        return durationEpochs * targetPerEpoch * baseReward;
    }

    /// @notice Everything a miner needs for the current epoch: its number, challenge and target,
    /// the weight it already paid (basis points of one solution), the whole unboosted reward (limited by
    /// the pool, before the split) and its last block.
    function work()
        external
        view
        returns (uint256 e, bytes32 challenge, uint256 currentTarget, uint256 weight, uint256 reward, uint256 lastBlock)
    {
        e = currentEpoch();
        challenge = challengeOf(e);
        (currentTarget, weight) = _workOf(e);
        reward = Math.min(rewardOf(e), rewardPool());
        lastBlock = startBlock + (e + 1) * epochBlocks - 1;
    }

    /// @notice Records of solutions that are still kept against replay.
    function replayRecords() external view returns (uint256) {
        return _tail - _head;
    }

    // ---------------------------------------------------------------- mining

    /// @notice Submit a solution found for epoch `e` (the current or the previous epoch). Pays the
    /// reward, times the beneficiary's booster: a quarter to the GHAI pool, and of the rest `feeBps` to `feeRecipient` and
    /// everything else to `beneficiary`. Returns what the beneficiary received.
    function submit(uint256 e, address beneficiary, address feeRecipient, uint16 feeBps, uint256 nonce)
        external
        nonReentrant
        returns (uint256 paid)
    {
        if (paused) revert EnforcedPause();
        if (beneficiary == address(0)) revert ZeroAddress();
        if (feeBps > maxRelayFeeBps) revert FeeTooHigh(feeBps, maxRelayFeeBps);
        if (feeRecipient == address(0) && feeBps != 0) revert FeeWithoutRecipient();
        uint256 cur = currentEpoch();
        if (cur >= durationEpochs) revert MiningEnded(durationEpochs - 1);
        if (e != cur && e + 1 != cur) revert StaleEpoch(e, cur);
        bytes32 digest = hashOf(challengeOf(e), beneficiary, feeRecipient, feeBps, nonce);
        _roll(cur);
        if (uint256(digest) > target) revert AboveTarget(digest, target);
        if (_usedIn[digest] != 0) revert AlreadySubmitted(digest);
        uint256 boost = boostOf(beneficiary);
        uint256 room = maxPerEpoch * ONE;
        uint256 weight = epochWeight + boost;
        if (weight > room) revert EpochFull(cur);
        uint256 reward = Math.min((baseReward * boost) / ONE, rewardPool());
        if (reward == 0) revert PoolEmpty();
        if (boost == ONE && freeDailyCap != 0) {
            uint256 day = block.timestamp / 1 days;
            FreeDay storage f = _free[beneficiary];
            uint256 used = f.day == day ? f.amount : 0;
            if (used + reward > freeDailyCap) revert DailyLimit(beneficiary, freeDailyCap);
            f.day = uint64(day);
            f.amount = uint192(used + reward);
        }

        _forget(cur);
        _usedIn[digest] = e + 1;
        _queue[_tail++] = digest;
        epochWeight = weight;
        epochSolutions += 1;
        if (room - weight < ONE) epochFullAt = block.number;
        totalSolutions += 1;
        totalPaid += reward;
        paid = _takeShare(beneficiary, reward);
        uint256 fee = (paid * feeBps) / 10_000;
        paid -= fee;
        minedBy[beneficiary] += paid;
        solutionsBy[beneficiary] += 1;
        emit Mined(cur, beneficiary, feeRecipient, paid, fee, digest, target, boost);

        _send(beneficiary, paid);
        if (fee != 0) _send(feeRecipient, fee);
        _payGhai(ghaiOwed);
    }

    function _allRewards() internal view override returns (uint256) {
        return totalPaid;
    }

    function _workOf(uint256 e) private view returns (uint256 t, uint256 weight) {
        if (e == epoch || totalSolutions == 0) return (target, e == epoch ? epochWeight : 0);
        return (_retarget(), 0);
    }

    function _roll(uint256 cur) private {
        if (cur == epoch) return;
        if (totalSolutions != 0) {
            uint256 old = target;
            target = _retarget();
            emit Retarget(cur, old, target, epochWeight);
        }
        epoch = cur;
        epochSolutions = 0;
        epochWeight = 0;
        epochFullAt = 0;
    }

    /// @dev New target after `epoch`, for the current epoch, from the weight it paid. An epoch that
    /// filled up early is counted at the rate it had until then, so a jump in hash rate is followed
    /// quickly.
    function _retarget() private view returns (uint256 t) {
        uint256 elapsed = currentEpoch() - epoch;
        uint256 solved = epochWeight;
        if (epochFullAt != 0) {
            uint256 used = epochFullAt - (startBlock + epoch * epochBlocks) + 1;
            solved = (solved * epochBlocks) / used;
        }
        uint256 expected = targetPerEpoch * ONE * elapsed;
        uint256 old = target;
        if (solved * MAX_STEP <= expected) {
            t = old > maxTarget / MAX_STEP ? maxTarget : old * MAX_STEP;
        } else if (solved >= expected * MAX_STEP) {
            t = old / MAX_STEP;
        } else {
            t = Math.mulDiv(old, expected, solved);
        }
        if (t > maxTarget) t = maxTarget;
        if (t == 0) t = 1;
    }

    /// @dev Deletes records of solutions whose challenge can no longer be used (older than the
    /// previous epoch). Records are kept in the order they were accepted.
    function _forget(uint256 cur) private {
        for (uint256 i; i < FORGET_PER_SOLUTION; ++i) {
            uint256 h = _head;
            if (h == _tail) return;
            bytes32 d = _queue[h];
            if (_usedIn[d] >= cur) return;
            delete _usedIn[d];
            delete _queue[h];
            _head = h + 1;
        }
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PaymentFailed(to);
    }

    // ---------------------------------------------------------------- boosters

    /// @notice Sets the booster of `account` (only the booster shop). `until` is the first block in
    /// which it no longer applies; bps 10000 or a past `until` removes it.
    function setBoost(address account, uint256 bps, uint256 until) external {
        if (msg.sender != booster) revert NotBooster(msg.sender);
        if (account == address(0)) revert ZeroAddress();
        if (bps < ONE || bps > maxBoostBps || until > type(uint64).max) revert BadBoost(bps, until);
        boosts[account] = Boost(uint32(bps), uint64(until));
        emit BoostSet(account, bps, until);
    }

    // ---------------------------------------------------------------- governance

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    function pause() external {
        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian(msg.sender);
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyAdmin {
        paused = false;
        emit Unpaused(msg.sender);
    }

    /// @notice Moves pool money out, only while mining is paused (for a new version or a fix) or
    /// after it has ended (the rest of the pool goes back, for example to the Ecosystem Safe). What is owed to the GHAI pool
    /// stays here for it.
    function withdraw(address payable to, uint256 amount) external onlyAdmin nonReentrant {
        if (!paused && block.number < endBlock()) revert NotPaused();
        if (to == address(0)) revert ZeroAddress();
        uint256 pool = rewardPool();
        if (amount > pool) revert NotEnoughPool(amount, pool);
        emit Withdrawn(to, amount);
        _send(to, amount);
    }

    /// @notice The contract allowed to set boosters (the booster shop). Zero stops new boosters;
    /// boosters already set keep running until they end.
    function setBooster(address newBooster) external onlyAdmin {
        emit BoosterChanged(booster, newBooster);
        booster = newBooster;
    }

    function setGuardian(address newGuardian) external onlyAdmin {
        if (newGuardian == address(0)) revert ZeroAddress();
        emit GuardianChanged(guardian, newGuardian);
        guardian = newGuardian;
    }

    function transferAdmin(address newAdmin) external onlyAdmin {
        if (newAdmin == address(0)) revert ZeroAddress();
        emit AdminChanged(admin, newAdmin);
        admin = newAdmin;
    }
}
