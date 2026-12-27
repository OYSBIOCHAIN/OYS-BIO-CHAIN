// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

/// @title OysBio health pool
/// @notice For every 1 OYS of staking reward that a staking contract has really paid, OysBio plans to add 0.25 OYS for
///         health programmes. The staker keeps the whole reward: this contract only reads how much was paid.
///
///         Counting. Every staking contract of ours keeps one number that only grows: all rewards paid so far. Anyone can
///         call `sync` for a source; what that number grew by since the last time is added to `rewardsCounted`. The same
///         reward therefore cannot be counted twice, nobody has to send a list of payments, and the staking contracts stay
///         as they are. A quarter of `rewardsCounted` is what is owed to the pool (`recorded`). It is worked out from the
///         whole sum each time, rounded down, so many small calls and one large call give the same result.
///
///         Owed is not paid. `recorded` says how much OysBio owes the pool, `funded` how much of it has arrived, and
///         `shortfall` the difference. Anyone can pay in with `fund`. Coins sent without `fund` are a gift: they can be used
///         for health programmes too, but they never make the shortfall look smaller.
///
///         Limits. All sources together can count at most 18,000,000 OYS of rewards (10,000,000 for holders and 8,000,000 for
///         validators), so at most 4,500,000 OYS can ever be owed. Each source has its own part of that, fixed when it is
///         added: a source that reports a wrong number can spoil its own part and nothing else, and no coin moves by it. A
///         source that stops answering stops only itself. A number that falls is ignored until it passes its old height.
///
///         Paying out. Only the admin (on the Mainnet a 48-hour timelock behind a multisig) pays out, each time with a
///         recipient, an amount, the hash of the document that explains it and a short public label. The contract cannot
///         know who the recipient is: the 48 hours in public and the published document are the check. Never put anything
///         about a patient into the label or into a document whose hash is used here. The guardian can stop payouts at once
///         and can do nothing else; only the admin opens them again.
///
///         The end. There is no end date, no upgrade and no way to take coins back: what is here can only leave as a payout
///         with a reference and a label. When every source is closed or has used its part, the shortfall is funded and the
///         last coins are paid out, the contract is simply empty.
contract OysBioHealthPool is ReentrancyGuard {
    string public constant VERSION = "1.0.0";
    /// @notice 0.25 OYS for every 1 OYS of reward paid. Fixed: nobody can change it.
    uint256 public constant CONTRIBUTION_BPS = 2_500;
    /// @notice The most rewards that all sources together can count.
    uint256 public constant MAX_REWARDS = 18_000_000 ether;
    /// @notice The most that can ever be owed to the pool or paid in with `fund`: a quarter of MAX_REWARDS.
    uint256 public constant MAX_CONTRIBUTION = 4_500_000 ether;
    uint256 public constant MAX_LABEL = 64;
    /// @dev Gas for reading one number from a source; our staking contracts need less than a tenth of it.
    uint256 private constant READ_GAS = 100_000;

    struct NewSource {
        address source;
        bytes4 getter; // the function without parameters that returns all rewards paid so far
        uint256 start; // rewards paid before this height are not counted
        uint256 limit; // the most rewards this source can count
    }

    struct Source {
        bytes4 getter; // 0 = not a source
        bool closed;
        uint256 start;
        uint256 limit;
        uint256 counted;
    }

    address public admin;
    address public pendingAdmin;
    address public guardian;
    bool public payoutsPaused;

    /// @notice Staking rewards counted so far, over all sources.
    uint256 public rewardsCounted;
    /// @notice The sum of the limits of the sources; what a closed source did not use is free again.
    uint256 public limitsGiven;
    /// @notice Paid in with `fund`, towards what is owed.
    uint256 public funded;
    uint256 public paidOut;
    uint256 public payoutCount;

    mapping(address source => Source) public sourceOf;
    mapping(bytes32 ref => bool) public refUsed;
    address[] private _sources;

    event SourceAdded(address indexed source, bytes4 getter, uint256 start, uint256 limit);
    event SourceClosed(address indexed source, uint256 counted);
    event Synced(address indexed source, uint256 rewards, uint256 rewardsCounted, uint256 recorded);
    event Funded(address indexed from, uint256 amount, uint256 funded);
    event GiftReceived(address indexed from, uint256 amount);
    event PaidOut(uint256 indexed id, address indexed to, bytes32 indexed ref, uint256 amount, string label);
    event PayoutsPaused(address indexed by);
    event PayoutsUnpaused(address indexed by);
    event GuardianChanged(address indexed previous, address indexed current);
    event AdminProposed(address indexed proposed);
    event AdminChanged(address indexed previous, address indexed current);

    error ZeroAddress();
    error ZeroAmount();
    error NotAdmin();
    error NotGuardian();
    error UnknownSource(address source);
    error SourceIsClosed(address source);
    error SourceExists(address source);
    error SourceUnreadable(address source);
    error BadStart(uint256 start, uint256 total);
    error LimitTooHigh(uint256 asked, uint256 free);
    error AboveMaximum(uint256 asked, uint256 free);
    error PayoutsArePaused();
    error NotEnough(uint256 asked, uint256 available);
    error BadRecipient();
    error BadReference();
    error BadLabel();
    error TransferFailed();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    constructor(address admin_, address guardian_, NewSource[] memory list) {
        if (admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        admin = admin_;
        guardian = guardian_;
        emit AdminChanged(address(0), admin_);
        emit GuardianChanged(address(0), guardian_);
        for (uint256 i; i < list.length; ++i) _addSource(list[i]);
    }

    // ---- counting: open to everyone ----

    /// @notice Counts the rewards that `source` has paid since the last call. Returns 0 when there is nothing new.
    function sync(address source) external returns (uint256 rewards) {
        Source storage s = sourceOf[source];
        if (s.getter == 0) revert UnknownSource(source);
        if (s.closed) revert SourceIsClosed(source);
        (bool ok, uint256 total) = _read(source, s.getter);
        if (!ok) revert SourceUnreadable(source);
        rewards = _new(s, total);
        if (rewards == 0) return 0;
        s.counted += rewards;
        rewardsCounted += rewards;
        emit Synced(source, rewards, rewardsCounted, recorded());
    }

    // ---- money in: open to everyone ----

    /// @notice Pays towards what is owed. It can be paid ahead, but never above MAX_CONTRIBUTION in all. It cannot be taken back.
    function fund() external payable {
        if (msg.value == 0) revert ZeroAmount();
        uint256 free = MAX_CONTRIBUTION - funded;
        if (msg.value > free) revert AboveMaximum(msg.value, free);
        funded += msg.value;
        emit Funded(msg.sender, msg.value, funded);
    }

    /// @notice A plain transfer is a gift: it is not counted as a payment of what OysBio owes.
    receive() external payable {
        emit GiftReceived(msg.sender, msg.value);
    }

    // ---- views ----

    /// @notice What OysBio owes the pool in all, paid or not: a quarter of the rewards counted.
    function recorded() public view returns (uint256) {
        return (rewardsCounted * CONTRIBUTION_BPS) / 10_000;
    }

    /// @notice The part of `recorded` that has not been paid in yet.
    function shortfall() external view returns (uint256) {
        uint256 r = recorded();
        return r > funded ? r - funded : 0;
    }

    /// @notice What can still be recorded before the maximum of 4,500,000 OYS is reached.
    function remaining() external view returns (uint256) {
        return MAX_CONTRIBUTION - recorded();
    }

    /// @notice Coins that came without `fund`.
    function gifts() external view returns (uint256) {
        return address(this).balance + paidOut - funded;
    }

    /// @notice Every source ever added, closed ones too.
    function sources() external view returns (address[] memory) {
        return _sources;
    }

    /// @notice What `source` answers now and what `sync` would count. `ok` is false when it does not answer or when its
    ///         number is lower than what was already counted: then something is wrong with it.
    function check(address source) external view returns (bool ok, uint256 total, uint256 rewards) {
        Source storage s = sourceOf[source];
        if (s.getter == 0) revert UnknownSource(source);
        (ok, total) = _read(source, s.getter);
        if (!ok) return (false, 0, 0);
        rewards = _new(s, total); // a closed source has no room left, so 0
        ok = total >= s.start + s.counted;
    }

    // ---- admin (the timelock) ----

    /// @notice Adds a staking contract. An address can be a source only once, so nothing it paid is ever counted again.
    function addSource(NewSource calldata n) external onlyAdmin {
        _addSource(n);
    }

    /// @notice Ends the counting for a source for good and frees what it did not use. It does not count first, because a source
    ///         that is closed may be a broken one: call `sync` before this for a source that works.
    function closeSource(address source) external onlyAdmin {
        Source storage s = sourceOf[source];
        if (s.getter == 0) revert UnknownSource(source);
        if (s.closed) revert SourceIsClosed(source);
        s.closed = true;
        limitsGiven -= s.limit - s.counted;
        s.limit = s.counted;
        emit SourceClosed(source, s.counted);
    }

    /// @notice Pays `amount` to a health programme. `ref` is the hash of the published document behind it, used once only.
    function payout(address payable to, uint256 amount, bytes32 ref, string calldata label) external onlyAdmin nonReentrant {
        if (payoutsPaused) revert PayoutsArePaused();
        if (to == address(0) || to == address(this)) revert BadRecipient();
        if (amount == 0) revert ZeroAmount();
        if (amount > address(this).balance) revert NotEnough(amount, address(this).balance);
        if (ref == 0 || refUsed[ref]) revert BadReference();
        if (bytes(label).length == 0 || bytes(label).length > MAX_LABEL) revert BadLabel();
        refUsed[ref] = true;
        paidOut += amount;
        emit PaidOut(++payoutCount, to, ref, amount, label);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Stops payouts at once (guardian or admin). Counting and paying in go on; only the admin unpauses.
    function pausePayouts() external {
        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian();
        payoutsPaused = true;
        emit PayoutsPaused(msg.sender);
    }

    function unpausePayouts() external onlyAdmin {
        payoutsPaused = false;
        emit PayoutsUnpaused(msg.sender);
    }

    function setGuardian(address g) external onlyAdmin {
        if (g == address(0)) revert ZeroAddress();
        emit GuardianChanged(guardian, g);
        guardian = g;
    }

    /// @notice Two-step admin change: the new admin accepts. Address 0 takes a proposal back.
    function proposeAdmin(address a) external onlyAdmin {
        pendingAdmin = a;
        emit AdminProposed(a);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin || msg.sender == address(0)) revert NotAdmin();
        emit AdminChanged(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }

    // ---- internal ----

    function _addSource(NewSource memory n) private {
        if (n.source == address(0)) revert ZeroAddress();
        if (sourceOf[n.source].getter != 0) revert SourceExists(n.source);
        if (n.limit == 0) revert ZeroAmount();
        uint256 free = MAX_REWARDS - limitsGiven;
        if (n.limit > free) revert LimitTooHigh(n.limit, free);
        // getter 0 would read as "not a source"; a source has to answer when it is added
        (bool ok, uint256 total) = _read(n.source, n.getter);
        if (!ok || n.getter == 0) revert SourceUnreadable(n.source);
        if (n.start > total) revert BadStart(n.start, total);
        sourceOf[n.source] = Source({getter: n.getter, closed: false, start: n.start, limit: n.limit, counted: 0});
        limitsGiven += n.limit;
        _sources.push(n.source);
        emit SourceAdded(n.source, n.getter, n.start, n.limit);
    }

    /// @dev The rewards above what was counted, never above the limit of the source; 0 when the number stood still or fell.
    function _new(Source storage s, uint256 total) private view returns (uint256) {
        if (total <= s.start) return 0;
        uint256 paid = total - s.start;
        if (paid > s.limit) paid = s.limit;
        return paid > s.counted ? paid - s.counted : 0;
    }

    /// @dev Reads one number: a static call (the source cannot change anything or call back into a write), with limited gas,
    ///      and at most one word of the answer is copied. Anything but one word is "no answer".
    function _read(address source, bytes4 getter) private view returns (bool ok, uint256 total) {
        assembly ("memory-safe") {
            mstore(0, getter)
            ok := staticcall(READ_GAS, source, 0, 4, 0, 32)
            ok := and(ok, eq(returndatasize(), 32))
            if ok { total := mload(0) }
        }
    }
}
