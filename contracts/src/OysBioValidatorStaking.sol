// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

/// @title OysBio validator staking
/// @notice A new validator locks at least `minStake` OYS here as its entry ticket and bond. The PT
/// (the registrar) checks the operator and, once the existing validators have voted its signing
/// key into the Clique signer set, activates it. At registration the validator chooses a lock term
/// (for example 6 months at 15%, 1 year at 17%, 3 years at 20%): from activation it cannot leave
/// before the term ends, and its stake earns the term's rate per year, paid from a reward pool that
/// the PT funds from the Ecosystem allocation: the chain itself pays no block rewards. Rewards are a
/// target paid from that pool, not a promise: what the pool cannot pay stays owed until it is funded.
/// A validator can relock for a longer or equal term at any time to move to that term's rate.
/// Rewards count at most `rewardCap` of a stake, so the pool's yearly cost is bounded by
/// maxValidators x rewardCap x the highest rate; a larger stake is allowed as extra bond.
///
/// Stakes and the reward pool are kept apart: rewards and pool withdrawals can only come from the
/// balance above the locked stakes, so no stake can ever pay a reward. A validator that goes offline
/// can be jailed (no rewards until unjailed); misconduct is slashed by the admin (the 48-hour
/// timelock), which leaves time to see it coming. Leaving takes an unbonding period, longer than the
/// timelock delay, so a slash for misconduct can still reach the stake.
///
/// Clique cannot read this contract: activation and removal here follow the validator votes on the
/// chain, which the registrar and the explorer check against the signer set.
contract OysBioValidatorStaking is ReentrancyGuard {
    string public constant VERSION = "1.3.0";
    uint256 public constant YEAR = 365 days;
    uint256 public constant MAX_APR_BPS = 5000;
    uint256 public constant MAX_VALIDATORS_LIMIT = 50;
    uint256 public constant MAX_NAME_BYTES = 64;
    /// @notice Candidates that may wait at once, kept apart from the validator slots (OYS-270): with
    /// the queue as long as the slots, ten throwaway bonds could hold off every new candidate; now
    /// that takes MAX_PENDING bonds, and the registrar can still reject any candidate at once.
    uint256 public constant MAX_PENDING = 50;
    uint256 public constant MAX_TERMS = 4;
    uint256 public constant MAX_TERM = 10 * 365 days;

    enum Status {
        None,
        Pending, // registered and bonded, waiting for the PT's check and the validator vote
        Active, // in the signer set, earning rewards
        Jailed, // in the signer set or just removed for downtime, not earning
        Exiting, // left or removed, stake unlocks at unlockAt
        Rejected, // not accepted, stake can be withdrawn at once
        Withdrawn // stake returned
    }

    struct Validator {
        Status status;
        address signer;
        uint64 registeredAt;
        uint64 activeSince;
        uint64 lastAccrual;
        uint64 unlockAt;
        uint64 lockUntil; // set at activation: activation time + the term
        uint8 term;
        uint256 stake;
        uint256 owed;
        uint256 claimed;
        uint256 slashed;
        string name;
    }

    uint256 public immutable minStake;
    uint256 public immutable maxValidators;
    uint256 public immutable unbondingPeriod;
    uint256 public immutable rewardCap;

    address public admin;
    address public registrar;
    address public guardian;
    address public treasury;
    bool public paused;
    uint256[] private _termDuration;
    uint256[] private _termApr;

    mapping(address => Validator) private _v;
    mapping(address => address) public operatorOfSigner;
    address[] private _operators;
    mapping(address => bool) private _known;
    address[] private _active; // Active and Jailed, at most maxValidators
    mapping(address => uint256) private _activeIndex; // index + 1
    uint256 public pendingCount;
    uint256 public totalLocked;
    uint256 public totalRewardsPaid;

    event Registered(address indexed operator, address indexed signer, uint256 stake, uint256 term, string name);
    event Relocked(address indexed operator, uint256 term, uint256 lockUntil);
    event StakeAdded(address indexed operator, uint256 amount, uint256 stake);
    event Activated(address indexed operator, address indexed signer);
    event Rejected(address indexed operator, string reason);
    event Jailed(address indexed operator, address indexed by, string reason);
    event Unjailed(address indexed operator);
    event ExitRequested(address indexed operator, address indexed by, uint256 unlockAt, string reason);
    event Withdrawn(address indexed operator, uint256 amount);
    event RewardsClaimed(address indexed operator, uint256 amount, uint256 stillOwed);
    event Slashed(address indexed operator, uint256 amount, string reason);
    event TermAprChanged(uint256 indexed term, uint256 oldBps, uint256 newBps);
    event RewardsFunded(address indexed from, uint256 amount);
    event RewardPoolWithdrawn(address indexed to, uint256 amount);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event RoleChanged(string role, address indexed previous, address indexed current);

    error ZeroAddress();
    error BadConfig(string what);
    error NotAdmin(address caller);
    error NotRegistrar(address caller);
    error NotGuardian(address caller);
    error NotOperator(address caller);
    error EnforcedPause();
    error StakeTooLow(uint256 sent, uint256 min);
    error BadName();
    error AlreadyRegistered(address operator);
    error SignerTaken(address signer, address operator);
    error QueueFull();
    error NoSlot(uint256 maxValidators);
    error WrongStatus(address operator, Status status);
    error StillLocked(uint256 unlockAt);
    error AprTooHigh(uint256 bps);
    error AmountTooHigh(uint256 amount, uint256 available);
    error PaymentFailed(address to);
    error NothingToClaim();
    error BadTerm(uint256 term);
    error ShorterLock(uint256 lockUntil, uint256 current);

    constructor(
        address admin_,
        address registrar_,
        address guardian_,
        address treasury_,
        uint256 minStake_,
        uint256 maxValidators_,
        uint256 unbondingPeriod_,
        uint256 rewardCap_,
        uint256[] memory termDurations_,
        uint256[] memory termAprs_
    ) payable {
        if (admin_ == address(0) || registrar_ == address(0) || guardian_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (minStake_ == 0) revert BadConfig("minStake");
        if (maxValidators_ == 0 || maxValidators_ > MAX_VALIDATORS_LIMIT) revert BadConfig("maxValidators");
        if (unbondingPeriod_ == 0 || unbondingPeriod_ > 365 days) revert BadConfig("unbondingPeriod");
        if (rewardCap_ < minStake_) revert BadConfig("rewardCap");
        uint256 n = termDurations_.length;
        if (n == 0 || n > MAX_TERMS || termAprs_.length != n) revert BadConfig("terms");
        for (uint256 i; i < n; ++i) {
            if (termDurations_[i] == 0 || termDurations_[i] > MAX_TERM || (i > 0 && termDurations_[i] <= termDurations_[i - 1])) revert BadConfig("termDuration");
            if (termAprs_[i] > MAX_APR_BPS) revert AprTooHigh(termAprs_[i]);
        }
        minStake = minStake_;
        maxValidators = maxValidators_;
        unbondingPeriod = unbondingPeriod_;
        rewardCap = rewardCap_;
        admin = admin_;
        registrar = registrar_;
        guardian = guardian_;
        treasury = treasury_;
        _termDuration = termDurations_;
        _termApr = termAprs_;
        emit RoleChanged("admin", address(0), admin_);
        emit RoleChanged("registrar", address(0), registrar_);
        emit RoleChanged("guardian", address(0), guardian_);
        emit RoleChanged("treasury", address(0), treasury_);
        for (uint256 i; i < n; ++i) emit TermAprChanged(i, 0, termAprs_[i]);
        if (msg.value != 0) emit RewardsFunded(msg.sender, msg.value);
    }

    /// @notice Funds the reward pool.
    receive() external payable {
        emit RewardsFunded(msg.sender, msg.value);
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    modifier onlyRegistrar() {
        if (msg.sender != registrar) revert NotRegistrar(msg.sender);
        _;
    }

    // ---------------------------------------------------------------- views

    /// @notice Money available for rewards: everything above the locked stakes.
    function rewardPool() public view returns (uint256) {
        return address(this).balance - totalLocked;
    }

    function validator(address operator) external view returns (Validator memory v, uint256 pendingRewards) {
        v = _v[operator];
        pendingRewards = v.owed + _accrued(v);
    }

    function operators() external view returns (address[] memory) {
        return _operators;
    }

    function activeValidators() external view returns (address[] memory) {
        return _active;
    }

    /// @notice The lock terms: their lengths in seconds and their reward rates in basis points.
    function terms() external view returns (uint256[] memory durations, uint256[] memory aprs) {
        return (_termDuration, _termApr);
    }

    function termCount() external view returns (uint256) {
        return _termDuration.length;
    }

    /// @notice The reward rate of an operator's term, in basis points.
    function aprOf(address operator) external view returns (uint256) {
        return _termApr[_v[operator].term];
    }

    function activeCount() public view returns (uint256) {
        return _active.length;
    }

    /// @notice Rewards owed now plus what all active validators earn per year at the current APR.
    function obligations() external view returns (uint256 owedNow, uint256 perYear) {
        for (uint256 i; i < _operators.length; ++i) {
            Validator storage v = _v[_operators[i]];
            owedNow += v.owed + _accrued(v);
            if (v.status == Status.Active) perYear += (_rewarded(v.stake) * _termApr[v.term]) / 10_000;
        }
    }

    function _accrued(Validator memory v) private view returns (uint256) {
        if (v.status != Status.Active || block.timestamp <= v.lastAccrual) return 0;
        return (_rewarded(v.stake) * _termApr[v.term] * (block.timestamp - v.lastAccrual)) / (10_000 * YEAR);
    }

    function _rewarded(uint256 stake) private view returns (uint256) {
        return stake < rewardCap ? stake : rewardCap;
    }

    /// @notice The most the pool pays in a year if every slot is filled at the cap and the highest rate.
    function maxYearlyRewards() external view returns (uint256 m) {
        for (uint256 i; i < _termApr.length; ++i) if (_termApr[i] > m) m = _termApr[i];
        m = (maxValidators * rewardCap * m) / 10_000;
    }

    function _settle(Validator storage v) private {
        if (v.status == Status.Active) v.owed += _accrued(v);
        v.lastAccrual = uint64(block.timestamp);
    }

    // ---------------------------------------------------------------- validators

    /// @notice Register as a validator candidate with `signer` as the Clique signing key and lock term
    /// `term`, bonding at least `minStake` OYS. The PT checks the operator before the validators vote.
    function register(address signer, string calldata name, uint256 term) external payable nonReentrant {
        if (term >= _termDuration.length) revert BadTerm(term);
        if (paused) revert EnforcedPause();
        if (signer == address(0)) revert ZeroAddress();
        if (msg.value < minStake) revert StakeTooLow(msg.value, minStake);
        uint256 len = bytes(name).length;
        if (len == 0 || len > MAX_NAME_BYTES) revert BadName();
        Validator storage v = _v[msg.sender];
        if (v.status != Status.None && v.status != Status.Withdrawn) revert AlreadyRegistered(msg.sender);
        address holder = operatorOfSigner[signer];
        if (holder != address(0)) revert SignerTaken(signer, holder);
        if (pendingCount >= MAX_PENDING) revert QueueFull();
        if (!_known[msg.sender]) {
            _known[msg.sender] = true;
            _operators.push(msg.sender);
        }
        uint256 claimed = v.claimed;
        uint256 slashed = v.slashed;
        uint256 owed = v.owed;
        _v[msg.sender] = Validator({
            status: Status.Pending,
            signer: signer,
            registeredAt: uint64(block.timestamp),
            activeSince: 0,
            lastAccrual: uint64(block.timestamp),
            unlockAt: 0,
            lockUntil: 0,
            term: uint8(term),
            stake: msg.value,
            owed: owed,
            claimed: claimed,
            slashed: slashed,
            name: name
        });
        operatorOfSigner[signer] = msg.sender;
        pendingCount += 1;
        totalLocked += msg.value;
        emit Registered(msg.sender, signer, msg.value, term, name);
    }

    function addStake() external payable nonReentrant {
        if (paused) revert EnforcedPause();
        Validator storage v = _v[msg.sender];
        if (v.status != Status.Pending && v.status != Status.Active && v.status != Status.Jailed) revert WrongStatus(msg.sender, v.status);
        _settle(v);
        v.stake += msg.value;
        totalLocked += msg.value;
        emit StakeAdded(msg.sender, msg.value, v.stake);
    }

    /// @notice Start leaving. Rewards stop now; the stake unlocks after the unbonding period (at
    /// once for a candidate that never became active).
    function requestExit() external {
        Validator storage v = _v[msg.sender];
        if (v.status == Status.None || v.status == Status.Exiting || v.status == Status.Rejected || v.status == Status.Withdrawn) {
            revert WrongStatus(msg.sender, v.status);
        }
        if (v.status != Status.Pending && block.timestamp < v.lockUntil) revert StillLocked(v.lockUntil);
        _exit(msg.sender, v, msg.sender, "requested by the operator");
    }

    /// @notice Move to lock term `term` from now, for its rate. The new lock may not end earlier
    /// than the current one.
    function relock(uint256 term) external {
        Validator storage v = _v[msg.sender];
        if (v.status != Status.Active && v.status != Status.Jailed) revert WrongStatus(msg.sender, v.status);
        if (term >= _termDuration.length) revert BadTerm(term);
        uint256 until = block.timestamp + _termDuration[term];
        if (until < v.lockUntil) revert ShorterLock(until, v.lockUntil);
        _settle(v);
        v.term = uint8(term);
        v.lockUntil = uint64(until);
        emit Relocked(msg.sender, term, until);
    }

    function withdraw() external nonReentrant {
        Validator storage v = _v[msg.sender];
        if (v.status != Status.Exiting && v.status != Status.Rejected) revert WrongStatus(msg.sender, v.status);
        if (block.timestamp < v.unlockAt) revert StillLocked(v.unlockAt);
        uint256 amount = v.stake;
        v.stake = 0;
        v.status = Status.Withdrawn;
        totalLocked -= amount;
        if (operatorOfSigner[v.signer] == msg.sender) delete operatorOfSigner[v.signer];
        emit Withdrawn(msg.sender, amount);
        _send(msg.sender, amount);
    }

    /// @notice Pays the rewards earned so far, as far as the reward pool allows; the rest stays owed.
    function claim() external nonReentrant returns (uint256 paid) {
        Validator storage v = _v[msg.sender];
        _settle(v);
        uint256 owed = v.owed;
        if (owed == 0) revert NothingToClaim();
        uint256 pool = rewardPool();
        paid = owed < pool ? owed : pool;
        if (paid == 0) revert AmountTooHigh(owed, 0);
        v.owed = owed - paid;
        v.claimed += paid;
        totalRewardsPaid += paid;
        emit RewardsClaimed(msg.sender, paid, owed - paid);
        _send(msg.sender, paid);
    }

    // ---------------------------------------------------------------- registrar (PT)

    /// @notice Activate a candidate after its signing key was voted into the signer set.
    function activate(address operator) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Pending) revert WrongStatus(operator, v.status);
        if (_active.length >= maxValidators) revert NoSlot(maxValidators);
        if (v.stake < minStake) revert StakeTooLow(v.stake, minStake);
        v.status = Status.Active;
        v.activeSince = uint64(block.timestamp);
        v.lastAccrual = uint64(block.timestamp);
        v.lockUntil = uint64(block.timestamp + _termDuration[v.term]);
        pendingCount -= 1;
        _active.push(operator);
        _activeIndex[operator] = _active.length;
        emit Activated(operator, v.signer);
    }

    function reject(address operator, string calldata reason) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Pending) revert WrongStatus(operator, v.status);
        v.status = Status.Rejected;
        v.unlockAt = uint64(block.timestamp);
        pendingCount -= 1;
        emit Rejected(operator, reason);
    }

    /// @notice Stop the rewards of a validator that is down or misbehaving (registrar or guardian).
    function jail(address operator, string calldata reason) external {
        if (msg.sender != registrar && msg.sender != guardian) revert NotGuardian(msg.sender);
        Validator storage v = _v[operator];
        if (v.status != Status.Active) revert WrongStatus(operator, v.status);
        _settle(v);
        v.status = Status.Jailed;
        emit Jailed(operator, msg.sender, reason);
    }

    function unjail(address operator) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Jailed) revert WrongStatus(operator, v.status);
        if (v.stake < minStake) revert StakeTooLow(v.stake, minStake);
        v.status = Status.Active;
        v.lastAccrual = uint64(block.timestamp);
        emit Unjailed(operator);
    }

    /// @notice Remove a validator (after the vote that took it out of the signer set).
    function remove(address operator, string calldata reason) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Active && v.status != Status.Jailed) revert WrongStatus(operator, v.status);
        _exit(operator, v, msg.sender, reason);
    }

    function _exit(address operator, Validator storage v, address by, string memory reason) private {
        _settle(v);
        if (v.status == Status.Pending) {
            pendingCount -= 1;
            v.unlockAt = uint64(block.timestamp);
        } else {
            uint256 idx = _activeIndex[operator];
            uint256 last = _active.length;
            if (idx != last) {
                address moved = _active[last - 1];
                _active[idx - 1] = moved;
                _activeIndex[moved] = idx;
            }
            _active.pop();
            delete _activeIndex[operator];
            v.unlockAt = uint64(block.timestamp + unbondingPeriod);
        }
        v.status = Status.Exiting;
        emit ExitRequested(operator, by, v.unlockAt, reason);
    }

    // ---------------------------------------------------------------- admin (timelock)

    /// @notice Takes `amount` of a validator's stake to the treasury for misconduct.
    function slash(address operator, uint256 amount, string calldata reason) external onlyAdmin nonReentrant {
        Validator storage v = _v[operator];
        if (v.status == Status.None || v.status == Status.Withdrawn) revert WrongStatus(operator, v.status);
        if (amount > v.stake) revert AmountTooHigh(amount, v.stake);
        _settle(v);
        v.stake -= amount;
        v.slashed += amount;
        totalLocked -= amount;
        if (v.status == Status.Active && v.stake < minStake) {
            v.status = Status.Jailed;
            emit Jailed(operator, msg.sender, "stake below the minimum after a slash");
        }
        emit Slashed(operator, amount, reason);
        _send(treasury, amount);
    }

    /// @notice Changes the rate of a lock term for the future; rewards earned so far are kept.
    function setTermApr(uint256 term, uint256 bps) external onlyAdmin {
        if (term >= _termDuration.length) revert BadTerm(term);
        if (bps > MAX_APR_BPS) revert AprTooHigh(bps);
        for (uint256 i; i < _active.length; ++i) _settle(_v[_active[i]]);
        emit TermAprChanged(term, _termApr[term], bps);
        _termApr[term] = bps;
    }

    /// @notice Takes money out of the reward pool (never out of the stakes).
    function withdrawRewardPool(address to, uint256 amount) external onlyAdmin nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 pool = rewardPool();
        if (amount > pool) revert AmountTooHigh(amount, pool);
        emit RewardPoolWithdrawn(to, amount);
        _send(to, amount);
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

    function setRegistrar(address a) external onlyAdmin {
        if (a == address(0)) revert ZeroAddress();
        emit RoleChanged("registrar", registrar, a);
        registrar = a;
    }

    function setGuardian(address a) external onlyAdmin {
        if (a == address(0)) revert ZeroAddress();
        emit RoleChanged("guardian", guardian, a);
        guardian = a;
    }

    function setTreasury(address a) external onlyAdmin {
        if (a == address(0)) revert ZeroAddress();
        emit RoleChanged("treasury", treasury, a);
        treasury = a;
    }

    function transferAdmin(address a) external onlyAdmin {
        if (a == address(0)) revert ZeroAddress();
        emit RoleChanged("admin", admin, a);
        admin = a;
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PaymentFailed(to);
    }
}
