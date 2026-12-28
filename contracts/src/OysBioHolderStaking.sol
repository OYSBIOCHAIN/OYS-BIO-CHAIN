// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {OysBioGhaiShare} from "./OysBioGhaiShare.sol";

/// @title OysBio holder staking ("Stake & earn")
/// @notice Any OYS holder stakes native OYS in a plan and earns the plan's yearly rate on it, counted
/// per second from block times: for example a flexible plan (unstake any time) at 7% and a 1-year
/// lock at 10%. The rate is fixed for the position when it is opened; a later rate change applies only
/// to new positions. Rewards come from a reward pool kept apart from the stakes (the Holder staking
/// rewards allocation, funded through its timelock): `rewardPool() = balance - totalStaked - ghaiOwed`, so a stake
/// never pays a reward and the admin can only withdraw what lies above the stakes and the rewards already
/// earned, booked or not (OYS-268: `reservedRewards()` adds the rewards earned since each position was
/// last booked, kept as a running sum so no loop over the stakers is needed). What the pool cannot pay stays owed to the staker and is paid once the pool is funded.
/// The guardian can pause new stakes; unstaking and claiming always work. The admin (the 48-hour
/// timelock) can end the rewards with at least 30 days of notice, and never before the end of any lock.
///
/// A quarter of every reward goes to the GHAI pool when it is paid (OysBioGhaiShare); the stake is never cut. The rate of a
/// plan, `owed`, `pending`, `totalOwed` and `totalPaid` count the whole reward: a plan of 12% pays the staker 9% and GHAI 3%.
/// `rewardsOf` and `splitReward` give both parts.
contract OysBioHolderStaking is OysBioGhaiShare {
    string public constant VERSION = "1.3.0";
    uint256 public constant YEAR = 365 days;
    uint256 public constant MAX_APR_BPS = 3000;
    uint256 public constant MAX_LOCK = 5 * 365 days;
    uint256 public constant MAX_POSITIONS = 20;
    uint256 public constant MIN_END_NOTICE = 30 days;

    struct Plan {
        uint64 lockSeconds;
        uint16 aprBps;
        bool open;
    }

    struct Position {
        uint128 amount; // stake still in the position (0 once unstaked)
        uint128 owed; // rewards earned and not yet paid, before the split
        uint64 start;
        uint64 lockUntil;
        uint64 lastAccrual;
        uint16 aprBps;
        uint8 plan;
        bool closed;
    }

    address public admin;
    address public guardian;
    bool public paused;
    uint256 public minStake;
    uint256 public maxTotalStaked;
    uint256 public totalStaked;
    uint256 public totalOwed;
    uint256 public totalPaid; // whole rewards: the part of the stakers and the part of GHAI
    uint256 public rewardsEnd; // 0 = rewards run until the admin sets an end
    uint256 public maxLockUntil;
    // Running sums over the open positions, so the rewards earned but not yet booked can be counted
    // without a loop (OYS-268): rateSum = sum of amount x aprBps, rateTimeSum = sum of amount x aprBps x
    // lastAccrual. Earned and not booked at time t = (rateSum x t - rateTimeSum) / (10_000 x YEAR).
    uint256 public rateSum;
    uint256 public rateTimeSum;

    Plan[] private _plans;
    mapping(address => Position[]) private _positions;

    event Staked(address indexed account, uint256 indexed id, uint256 plan, uint256 amount, uint256 aprBps, uint256 lockUntil);
    event Unstaked(address indexed account, uint256 indexed id, uint256 amount);
    /// @dev `amount` is the whole reward; RewardSplit, in the same transaction, has both parts.
    event RewardsPaid(address indexed account, uint256 indexed id, uint256 amount, uint256 stillOwed);
    event RewardsFunded(address indexed from, uint256 amount);
    event PlanChanged(uint256 indexed plan, uint256 lockSeconds, uint256 aprBps, bool open);
    event LimitsChanged(uint256 minStake, uint256 maxTotalStaked);
    event RewardsEndChanged(uint256 rewardsEnd);
    event RewardPoolWithdrawn(address indexed to, uint256 amount);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event RoleChanged(string role, address indexed previous, address indexed current);

    error ZeroAddress();
    error BadConfig(string what);
    error NotAdmin(address caller);
    error NotGuardian(address caller);
    error EnforcedPause();
    error PlanClosed(uint256 plan);
    error StakeTooLow(uint256 sent, uint256 min);
    error CapReached(uint256 totalStaked, uint256 cap);
    error TooManyPositions();
    error NoPosition(uint256 id);
    error Locked(uint256 lockUntil);
    error AlreadyUnstaked(uint256 id);
    error LockPastRewardsEnd(uint256 lockUntil, uint256 rewardsEnd);
    error NotEnoughPool(uint256 requested, uint256 available);
    error TransferFailed();
    error AprBelowMinimum(uint256 apr, uint256 minApr);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    constructor(address admin_, address guardian_, uint256 minStake_, uint256 maxTotalStaked_, uint64[] memory locks, uint16[] memory aprs, address ghaiPool_)
        OysBioGhaiShare(ghaiPool_)
    {
        if (admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (minStake_ == 0 || maxTotalStaked_ < minStake_) revert BadConfig("limits");
        if (locks.length == 0 || locks.length != aprs.length || locks.length > 8) revert BadConfig("plans");
        admin = admin_;
        guardian = guardian_;
        minStake = minStake_;
        maxTotalStaked = maxTotalStaked_;
        // the first admin, guardian and limits are logged like any later change, so indexers see them from the start (OYS-276)
        emit RoleChanged("admin", address(0), admin_);
        emit RoleChanged("guardian", address(0), guardian_);
        emit LimitsChanged(minStake_, maxTotalStaked_);
        for (uint256 i; i < locks.length; ++i) _addPlan(locks[i], aprs[i]);
    }

    /// @notice Plain transfers fund the reward pool.
    receive() external payable {
        emit RewardsFunded(msg.sender, msg.value);
    }

    // ---- staking ----

    function stake(uint256 plan) external payable nonReentrant returns (uint256 id) {
        return _stake(plan);
    }

    /// @notice Same as stake, but reverts if the plan's rate at execution is below `minAprBps` (caller bound, OYS-857).
    /// `minAprBps` is the whole rate, before the split: 1200 for a plan of 12%, of which the staker gets 9%.
    function stake(uint256 plan, uint256 minAprBps) external payable nonReentrant returns (uint256 id) {
        if (plan < _plans.length && _plans[plan].aprBps < minAprBps) revert AprBelowMinimum(_plans[plan].aprBps, minAprBps);
        return _stake(plan);
    }

    function _stake(uint256 plan) private returns (uint256 id) {
        if (paused) revert EnforcedPause();
        if (plan >= _plans.length || !_plans[plan].open) revert PlanClosed(plan);
        if (msg.value < minStake) revert StakeTooLow(msg.value, minStake);
        if (totalStaked + msg.value > maxTotalStaked) revert CapReached(totalStaked, maxTotalStaked);
        Plan memory p = _plans[plan];
        uint256 lockUntil = block.timestamp + p.lockSeconds;
        if (rewardsEnd != 0 && lockUntil > rewardsEnd) revert LockPastRewardsEnd(lockUntil, rewardsEnd);
        Position[] storage list = _positions[msg.sender];
        id = list.length;
        for (uint256 i; i < list.length; ++i) {
            if (list[i].closed && list[i].owed == 0) {
                id = i;
                break;
            }
        }
        if (id == list.length) {
            if (list.length >= MAX_POSITIONS) revert TooManyPositions();
            list.push();
        }
        list[id] = Position({
            amount: uint128(msg.value), owed: 0, start: uint64(block.timestamp), lockUntil: uint64(lockUntil),
            lastAccrual: uint64(block.timestamp), aprBps: p.aprBps, plan: uint8(plan), closed: false
        });
        totalStaked += msg.value;
        uint256 rate = msg.value * p.aprBps;
        rateSum += rate;
        rateTimeSum += rate * block.timestamp;
        if (lockUntil > maxLockUntil) maxLockUntil = lockUntil;
        emit Staked(msg.sender, id, plan, msg.value, p.aprBps, lockUntil);
    }

    /// @notice Pays the rewards earned so far (as far as the pool allows; the rest stays owed): three quarters to the staker,
    /// a quarter to the GHAI pool. Returns what the staker received.
    function claim(uint256 id) external nonReentrant returns (uint256 paid) {
        Position storage p = _position(msg.sender, id);
        _accrue(p);
        paid = _takeRewards(msg.sender, id, p);
        _send(msg.sender, paid);
        if (paid != 0) _payGhai(ghaiOwed);
    }

    /// @notice Returns the stake once the lock has ended (a flexible plan has no lock), always in full, and pays the
    /// rewards like `claim`.
    function unstake(uint256 id) external nonReentrant returns (uint256 amount) {
        Position storage p = _position(msg.sender, id);
        if (p.closed) revert AlreadyUnstaked(id);
        if (block.timestamp < p.lockUntil) revert Locked(p.lockUntil);
        _accrue(p);
        // Rewards are taken while this stake still counts as a stake, so they can only come from the pool.
        uint256 paid = _takeRewards(msg.sender, id, p);
        amount = p.amount;
        uint256 rate = amount * p.aprBps;
        rateSum -= rate;
        rateTimeSum -= rate * p.lastAccrual;
        p.amount = 0;
        p.closed = true;
        totalStaked -= amount;
        emit Unstaked(msg.sender, id, amount);
        _send(msg.sender, amount + paid);
        if (paid != 0) _payGhai(ghaiOwed);
    }

    // ---- views ----

    function plans() external view returns (Plan[] memory) {
        return _plans;
    }

    function positionsOf(address account) external view returns (Position[] memory list, uint256[] memory pending) {
        list = _positions[account];
        pending = new uint256[](list.length);
        for (uint256 i; i < list.length; ++i) pending[i] = list[i].owed + _earned(list[i]);
    }

    /// @notice The rewards of one position that are not paid yet: the whole reward, the part of the staker, the part of GHAI.
    function rewardsOf(address account, uint256 id) external view returns (uint256 reward, uint256 toAccount, uint256 toGhai) {
        Position storage p = _position(account, id);
        reward = p.owed + _earned(p);
        (toAccount, toGhai) = splitReward(reward);
    }

    /// @notice OYS available for rewards: the balance above the stakes and above what is already owed to the GHAI pool.
    function rewardPool() public view returns (uint256) {
        return address(this).balance - totalStaked - ghaiOwed;
    }

    /// @notice Rewards earned by open positions since they were last booked (rounded up, so the
    /// reserve never falls short of the sum of the positions).
    function unbookedRewards() public view returns (uint256) {
        uint256 end = block.timestamp;
        if (rewardsEnd != 0 && rewardsEnd < end) end = rewardsEnd;
        uint256 a = rateSum * end;
        if (a <= rateTimeSum) return 0;
        uint256 d = 10_000 * YEAR;
        return (a - rateTimeSum + d - 1) / d;
    }

    /// @notice Rewards the pool must keep for the stakers: booked and not yet booked.
    function reservedRewards() public view returns (uint256) {
        return totalOwed + unbookedRewards();
    }

    /// @notice Most rewards a year can cost with the cap full at the highest open rate.
    function maxYearlyRewards() external view returns (uint256 m) {
        uint256 n = _plans.length;
        for (uint256 i; i < n; ++i) if (_plans[i].open && _plans[i].aprBps > m) m = _plans[i].aprBps;
        m = (maxTotalStaked * m) / 10_000;
    }

    // ---- admin (the timelock) and guardian ----

    function addPlan(uint64 lockSeconds, uint16 aprBps) external onlyAdmin {
        _addPlan(lockSeconds, aprBps);
    }

    /// @notice Changes a plan for new positions only; open positions keep their rate and lock.
    function setPlan(uint256 plan, uint16 aprBps, bool open) external onlyAdmin {
        if (plan >= _plans.length) revert BadConfig("plan");
        if (aprBps > MAX_APR_BPS) revert BadConfig("apr");
        _plans[plan].aprBps = aprBps;
        _plans[plan].open = open;
        emit PlanChanged(plan, _plans[plan].lockSeconds, aprBps, open);
    }

    function setLimits(uint256 minStake_, uint256 maxTotalStaked_) external onlyAdmin {
        if (minStake_ == 0 || maxTotalStaked_ < minStake_) revert BadConfig("limits");
        minStake = minStake_;
        maxTotalStaked = maxTotalStaked_;
        emit LimitsChanged(minStake_, maxTotalStaked_);
    }

    /// @notice Ends the rewards at `end` (0 removes the end). An end needs 30 days of notice and cannot
    /// fall before the end of any lock, so a locked staker always earns the full term.
    function setRewardsEnd(uint256 end) external onlyAdmin {
        // An ended program stays ended: reopening would pay for the time after the end.
        if (rewardsEnd != 0 && rewardsEnd <= block.timestamp) revert BadConfig("ended");
        if (end != 0 && (end < block.timestamp + MIN_END_NOTICE || end < maxLockUntil)) revert BadConfig("end");
        rewardsEnd = end;
        emit RewardsEndChanged(end);
    }

    /// @notice Withdraws pool OYS that is neither a stake nor an earned reward, booked or not (OYS-268).
    function withdrawRewardPool(address payable to, uint256 amount) external onlyAdmin nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 pool = rewardPool();
        uint256 reserved = reservedRewards();
        uint256 free = pool > reserved ? pool - reserved : 0;
        if (amount > free) revert NotEnoughPool(amount, free);
        emit RewardPoolWithdrawn(to, amount);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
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

    function setGuardian(address g) external onlyAdmin {
        if (g == address(0)) revert ZeroAddress();
        emit RoleChanged("guardian", guardian, g);
        guardian = g;
    }

    function transferAdmin(address a) external onlyAdmin {
        if (a == address(0)) revert ZeroAddress();
        emit RoleChanged("admin", admin, a);
        admin = a;
    }

    // ---- internal ----

    function _addPlan(uint64 lockSeconds, uint16 aprBps) private {
        if (lockSeconds > MAX_LOCK) revert BadConfig("lock");
        if (aprBps > MAX_APR_BPS) revert BadConfig("apr");
        if (_plans.length >= 8) revert BadConfig("plans");
        _plans.push(Plan({lockSeconds: lockSeconds, aprBps: aprBps, open: true}));
        emit PlanChanged(_plans.length - 1, lockSeconds, aprBps, true);
    }

    function _position(address account, uint256 id) private view returns (Position storage p) {
        if (id >= _positions[account].length) revert NoPosition(id);
        p = _positions[account][id];
    }

    function _earned(Position memory p) private view returns (uint256) {
        uint256 end = block.timestamp;
        if (rewardsEnd != 0 && rewardsEnd < end) end = rewardsEnd;
        if (p.amount == 0 || end <= p.lastAccrual) return 0;
        return (uint256(p.amount) * p.aprBps * (end - p.lastAccrual)) / (10_000 * YEAR);
    }

    function _accrue(Position storage p) private {
        uint256 add = _earned(p);
        uint256 end = block.timestamp;
        if (rewardsEnd != 0 && rewardsEnd < end) end = rewardsEnd;
        if (end > p.lastAccrual) {
            if (p.amount > 0) rateTimeSum += uint256(p.amount) * p.aprBps * (end - p.lastAccrual);
            p.lastAccrual = uint64(end);
        }
        if (add > 0) {
            p.owed += uint128(add);
            totalOwed += add;
        }
    }

    function _allRewards() internal view override returns (uint256) {
        return totalPaid;
    }

    /// @dev Books the rewards the pool can pay now and returns the part of the staker; the caller sends it after all state
    /// changes, and then the part of GHAI.
    function _takeRewards(address account, uint256 id, Position storage p) private returns (uint256 toAccount) {
        uint256 pool = rewardPool();
        uint256 pay = p.owed < pool ? p.owed : pool;
        if (pay > 0) {
            p.owed -= uint128(pay);
            totalOwed -= pay;
            totalPaid += pay;
            toAccount = _takeShare(account, pay);
        }
        emit RewardsPaid(account, id, pay, p.owed);
    }

    function _send(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
