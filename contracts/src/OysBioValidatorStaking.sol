// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {OysBioGhaiShare} from "./OysBioGhaiShare.sol";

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
/// Seat cap per party (1.4.0, owner decision 23 Dec 2026): hybrid finality needs more than half of
/// the n validators for a Safe round (at least three), and two such quorums share two members of an
/// even set, so one party with two seats could cheat. No party may therefore hold more than one seat,
/// counted over the staked validators plus `outsideSeats` (the Company's own validators, which are not
/// staked here). The registrar declares which party runs a candidate (setParty); an operator with
/// no declared party counts as a party of its own. The bootstrap party (OysBio) may exceed the cap
/// only while no independent party holds a staked seat, so its share falls to one seat as partners join.
///
/// Clique cannot read this contract: activation and removal here follow the validator votes on the
/// chain, which the registrar and the explorer check against the signer set.
///
/// A quarter of every reward goes to the GHAI pool when it is paid (OysBioGhaiShare). A stake is never cut, also not when it is
/// returned or slashed. The rates, `owed`, `claimed` and `totalRewardsPaid` count the whole reward: a term of 20% pays the
/// validator 15% and GHAI 5%. `rewardsOf` and `splitReward` give both parts.
contract OysBioValidatorStaking is OysBioGhaiShare {
    string public constant VERSION = "1.5.0";
    uint256 public constant SLASH_WINDOW = 7 days; // ST-1
    uint256 public constant YEAR = 365 days;
    uint256 public constant MAX_APR_BPS = 5000;
    uint256 public constant MAX_VALIDATORS_LIMIT = 50;
    uint256 public constant MAX_NAME_BYTES = 64;
    /// @notice Candidates that may wait at once, kept apart from the validator slots (OYS-270): with
    /// the queue as long as the slots, ten throwaway bonds could hold off every new candidate; now
    /// that takes MAX_PENDING bonds, and the registrar can still reject any candidate at once.
    uint256 public constant MAX_PENDING = 50;
    uint256 public constant MAX_TERMS = 4;
    /// @notice The most one slash call takes, in basis points of the validator's current stake (OYS-269).
    uint256 public constant MAX_SLASH_BPS = 5000;
    uint256 public constant MAX_TERM = 10 * 365 days;
    bytes32 public constant BOOTSTRAP_PARTY = keccak256("oysbio");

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
        uint256 owed; // before the split
        uint256 claimed; // whole rewards paid so far: the part of the validator and the part of GHAI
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
    uint256 public totalRewardsPaid; // whole rewards: the part of the validators and the part of GHAI
    // appended in 1.3.0 (storage stays additive)
    mapping(address => uint256) private _operatorIndex; // index + 1 in _operators
    // appended for ST-3 / ST-1 (storage stays additive)
    mapping(address => uint256) private _minApr; // ST-3: the caller bound of register(.., minAprBps), checked again at activate
    mapping(address => uint256) private _slashWindowStart; // ST-1: start of the 7-day slash window
    mapping(address => uint256) private _slashWindowBase; // ST-1: stake at the start of that window
    mapping(address => uint256) private _slashWindowTotal; // ST-1: slashed inside it
    // appended in 1.4.0: seat cap per party
    mapping(address => bytes32) private _party; // declared by the registrar while Pending; 0 = the operator itself
    mapping(bytes32 => uint256) public partySeats; // Active and Jailed seats per party
    uint256 public outsideSeats; // Clique seats of the bootstrap party that are not staked here

    event Registered(address indexed operator, address indexed signer, uint256 stake, uint256 term, string name);
    event Relocked(address indexed operator, uint256 term, uint256 lockUntil);
    event StakeAdded(address indexed operator, uint256 amount, uint256 stake);
    event Activated(address indexed operator, address indexed signer);
    event Rejected(address indexed operator, string reason);
    event Jailed(address indexed operator, address indexed by, string reason);
    event Unjailed(address indexed operator);
    event ExitRequested(address indexed operator, address indexed by, uint256 unlockAt, string reason);
    event Withdrawn(address indexed operator, uint256 amount);
    /// @dev `amount` is the whole reward; RewardSplit, in the same transaction, has both parts.
    event RewardsClaimed(address indexed operator, uint256 amount, uint256 stillOwed);
    event Slashed(address indexed operator, uint256 amount, string reason);
    event TermAprChanged(uint256 indexed term, uint256 oldBps, uint256 newBps);
    event RewardsFunded(address indexed from, uint256 amount);
    event RewardPoolWithdrawn(address indexed to, uint256 amount);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event RoleChanged(string role, address indexed previous, address indexed current);
    event PartySet(address indexed operator, bytes32 indexed party);
    event OutsideSeatsChanged(uint256 previous, uint256 current);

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
    error AprBelowMinimum(uint256 apr, uint256 minApr);
    error SlashTooLarge(uint256 amount, uint256 maxAmount);
    error SeatCap(bytes32 party, uint256 seats, uint256 cap);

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
        uint256[] memory termAprs_,
        address ghaiPool_
    ) payable OysBioGhaiShare(ghaiPool_) {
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

    /// @notice Money available for rewards: everything above the locked stakes and above what is already owed to the GHAI pool.
    function rewardPool() public view returns (uint256) {
        return address(this).balance - totalLocked - ghaiOwed;
    }

    /// @notice The rewards of a validator that are not paid yet: the whole reward, the part of the validator, the part of GHAI.
    function rewardsOf(address operator) external view returns (uint256 reward, uint256 toAccount, uint256 toGhai) {
        Validator memory v = _v[operator];
        reward = v.owed + _accrued(v);
        (toAccount, toGhai) = splitReward(reward);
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

    /// @notice The party an operator counts for: the declared one, or the operator itself.
    function partyOf(address operator) public view returns (bytes32) {
        bytes32 p = _party[operator];
        return p == bytes32(0) ? bytes32(uint256(uint160(operator))) : p;
    }

    /// @notice The seat cap per party for n validators: one seat for every n (hybrid finality: two
    /// quorums of more than half share two members of an even set, so one party with two seats could cheat).
    /// @dev The cap does not depend on n; the parameter stays, without a name, so the function selector does not change.
    function seatCap(uint256) public pure returns (uint256) {
        return 1;
    }

    function activeCount() public view returns (uint256) {
        return _active.length;
    }

    /// @notice Rewards owed now plus what all active validators earn per year at the current APR.
    function obligations() public view returns (uint256 owedNow, uint256 perYear) {
        uint256 n = _operators.length;
        for (uint256 i; i < n; ++i) {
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
        uint256 n = _termApr.length;
        for (uint256 i; i < n; ++i) if (_termApr[i] > m) m = _termApr[i];
        m = (maxValidators * rewardCap * m) / 10_000;
    }

    /// @dev A finished operator (stake returned, nothing owed) leaves the list so the views stay short
    /// (OYS-127). Its record stays; registering again adds it back.
    function _dropIfDone(address operator, Validator storage v) private {
        if (v.status != Status.Withdrawn || v.owed != 0) return;
        uint256 idx = _operatorIndex[operator];
        if (idx == 0) return;
        uint256 last = _operators.length;
        if (idx != last) {
            address moved = _operators[last - 1];
            _operators[idx - 1] = moved;
            _operatorIndex[moved] = idx;
        }
        _operators.pop();
        delete _operatorIndex[operator];
        _known[operator] = false;
    }

    function _settle(Validator storage v) private {
        if (v.status == Status.Active) v.owed += _accrued(v);
        v.lastAccrual = uint64(block.timestamp);
    }

    // ---------------------------------------------------------------- validators

    /// @notice Register as a validator candidate with `signer` as the Clique signing key and lock term
    /// `term`, bonding at least `minStake` OYS. The PT checks the operator before the validators vote.
    function register(address signer, string calldata name, uint256 term) external payable nonReentrant {
        _minApr[msg.sender] = 0; // ST-3: an older bound of a former registration does not stay
        _register(signer, name, term);
    }

    /// @notice Same as register, but reverts if the term's rate at execution is below `minAprBps`
    /// (caller bound, OYS-857): the rate cannot be lowered between signing and execution. `minAprBps` is the whole rate,
    /// before the split: 2000 for a term of 20%, of which the validator gets 15%.
    function register(address signer, string calldata name, uint256 term, uint256 minAprBps) external payable nonReentrant {
        if (term < _termApr.length && _termApr[term] < minAprBps) revert AprBelowMinimum(_termApr[term], minAprBps);
        _minApr[msg.sender] = minAprBps; // ST-3: rewards start at activate, so the bound is checked there too
        _register(signer, name, term);
    }

    function _register(address signer, string calldata name, uint256 term) private {
        if (term >= _termDuration.length) revert BadTerm(term);
        if (paused) revert EnforcedPause();
        if (signer == address(0)) revert ZeroAddress();
        if (msg.value < minStake) revert StakeTooLow(msg.value, minStake);
        uint256 len = bytes(name).length;
        if (len == 0 || len > MAX_NAME_BYTES) revert BadName();
        Validator storage v = _v[msg.sender];
        if (v.status != Status.None && v.status != Status.Withdrawn) revert AlreadyRegistered(msg.sender);
        delete _party[msg.sender]; // a new registration declares its party again
        address holder = operatorOfSigner[signer];
        if (holder != address(0)) revert SignerTaken(signer, holder);
        if (pendingCount >= MAX_PENDING) revert QueueFull();
        if (!_known[msg.sender]) {
            _known[msg.sender] = true;
            _operators.push(msg.sender);
            _operatorIndex[msg.sender] = _operators.length;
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
        _dropIfDone(msg.sender, v);
        emit Withdrawn(msg.sender, amount);
        _send(msg.sender, amount);
    }

    /// @notice Pays the rewards earned so far, as far as the reward pool allows; the rest stays owed. Three quarters go to the
    /// validator, a quarter to the GHAI pool. Returns what the validator received.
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
        _dropIfDone(msg.sender, v);
        emit RewardsClaimed(msg.sender, paid, owed - paid);
        paid = _takeShare(msg.sender, paid);
        _send(msg.sender, paid);
        _payGhai(ghaiOwed);
    }

    function _allRewards() internal view override returns (uint256) {
        return totalRewardsPaid;
    }

    // ---------------------------------------------------------------- registrar (PT)

    /// @notice Activate a candidate after its signing key was voted into the signer set.
    function activate(address operator) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Pending) revert WrongStatus(operator, v.status);
        if (_active.length >= maxValidators) revert NoSlot(maxValidators);
        if (v.stake < minStake) revert StakeTooLow(v.stake, minStake);
        // ST-3: the rate may have been lowered between register and activate
        if (_termApr[v.term] < _minApr[operator]) revert AprBelowMinimum(_termApr[v.term], _minApr[operator]);
        _takeSeat(partyOf(operator));
        v.status = Status.Active;
        v.activeSince = uint64(block.timestamp);
        v.lastAccrual = uint64(block.timestamp);
        v.lockUntil = uint64(block.timestamp + _termDuration[v.term]);
        pendingCount -= 1;
        _active.push(operator);
        _activeIndex[operator] = _active.length;
        emit Activated(operator, v.signer);
    }

    /// @dev Seat cap: after this activation no party holds more than one of the n seats
    /// (staked validators + outsideSeats). The bootstrap party, which also holds the outside seats,
    /// may only exceed it while every staked seat is its own.
    function _takeSeat(bytes32 p) private {
        uint256 n = outsideSeats + _active.length + 1;
        uint256 cap = seatCap(n);
        uint256 seats = partySeats[p] + 1;
        if (p == BOOTSTRAP_PARTY) {
            bool independents = _active.length > partySeats[p];
            if (outsideSeats + seats > cap && independents) revert SeatCap(p, outsideSeats + seats, cap);
        } else if (seats > cap) {
            revert SeatCap(p, seats, cap);
        }
        partySeats[p] = seats;
    }

    /// @notice Declare the party that runs a candidate (before activate). Operators of one party share a seat count.
    function setParty(address operator, bytes32 party) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Pending) revert WrongStatus(operator, v.status);
        _party[operator] = party;
        emit PartySet(operator, party);
    }

    function reject(address operator, string calldata reason) external onlyRegistrar {
        Validator storage v = _v[operator];
        if (v.status != Status.Pending) revert WrongStatus(operator, v.status);
        v.status = Status.Rejected;
        v.unlockAt = uint64(block.timestamp);
        // free the signer key at once: a stranger's squat only lasts until the registrar rejects (OYS-126)
        if (operatorOfSigner[v.signer] == operator) delete operatorOfSigner[v.signer];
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
            // ST-4: free the signer key like reject() does
            if (operatorOfSigner[v.signer] == operator) delete operatorOfSigner[v.signer];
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
            partySeats[partyOf(operator)] -= 1;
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
        uint256 maxSlash = (v.stake * MAX_SLASH_BPS) / 10_000;
        if (amount > maxSlash) revert SlashTooLarge(amount, maxSlash);
        // ST-1: all slashes inside one 7-day window together stay below MAX_SLASH_BPS of the stake at its start
        if (_slashWindowStart[operator] == 0 || block.timestamp >= _slashWindowStart[operator] + SLASH_WINDOW) {
            _slashWindowStart[operator] = block.timestamp;
            _slashWindowBase[operator] = v.stake;
            _slashWindowTotal[operator] = 0;
        }
        uint256 windowMax = (_slashWindowBase[operator] * MAX_SLASH_BPS) / 10_000;
        if (_slashWindowTotal[operator] + amount > windowMax) revert SlashTooLarge(_slashWindowTotal[operator] + amount, windowMax);
        _slashWindowTotal[operator] += amount;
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
        uint256 n = _active.length;
        for (uint256 i; i < n; ++i) _settle(_v[_active[i]]);
        emit TermAprChanged(term, _termApr[term], bps);
        _termApr[term] = bps;
    }

    /// @notice Takes money out of the reward pool (never out of the stakes).
    function withdrawRewardPool(address to, uint256 amount) external onlyAdmin nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 pool = rewardPool();
        // keep what validators already earned (OYS-269)
        // ST-2: and 30 days of what the active validators keep earning
        (uint256 owedNow, uint256 perYear) = obligations();
        uint256 reserved = owedNow + (perYear * 30 days) / YEAR;
        uint256 free = pool > reserved ? pool - reserved : 0;
        if (amount > free) revert AmountTooHigh(amount, free);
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

    /// @notice The number of Clique seats of the bootstrap party that are not staked here (timelock).
    function setOutsideSeats(uint256 seats) external onlyAdmin {
        if (seats > MAX_VALIDATORS_LIMIT) revert BadConfig("outsideSeats");
        emit OutsideSeatsChanged(outsideSeats, seats);
        outsideSeats = seats;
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
