// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";
import {Math} from "oz54/utils/math/Math.sol";

interface IPriceReserve {
    function usd() external view returns (address);
    function capacity() external view returns (uint256);
}

/// @title OysBio release (tokenomics v3)
/// @notice Every OYS that is not free yet sits here: the tokens of the private and public sale buyers, every other
/// allocation, and whatever holders stake themselves.
///  - Release: a grant is released on fixed days after the listing, for a sale buyer 20% on the listing day and the rest
///    in equal daily parts. Nobody can change a grant.
///  - Staking: sale grants (locked part included) and staked tokens earn 7% a year, per second, from a reward pool that is
///    part of this contract. Rewards are added to the position. When the pool is empty the rate stops. Other allocations
///    earn nothing here; once their coins are released, whoever holds them can stake them like anybody else.
///  - Exit: released tokens stay staked until their owner asks for them. Requests are served in order, sale buyers first,
///    everybody else after them, and only while the OYS outside staking stay within what the pool and the price reserve
///    can take at $0.50 (`OysBioPriceReserve.capacity`). When there is room, the tokens arrive in the same transaction.
///  - While a request waits its owner can offer it: a buyer pays the owner, at the owner's price and never under $0.60, and
///    the tokens stay staked in the buyer's name, so nothing reaches the market. Without a price a request is not for sale.
///    Sale buyers sell first here too, as long as they offer at no more than $1.20.
///  - If the dollar of the reserve breaks (its balance cannot be read), nobody leaves for 30 days; after that the gate is
///    open, so a broken dollar can never keep the holders' own coins here.
/// The list of the grants and the size of the reward pool are fixed when the contract is made (`Plan`): the admin can only
/// load exactly that list, and then open the contract once; before that nothing can leave it. After that the only role left
/// is the guardian, who can pause new stakes and purchases; requests, exits and cancellations cannot be paused.
/// From the opening until the listing (at most 90 days) holders can stake, and an allocation whose release starts on the
/// listing day can already pay its first part out as stakes (`payStaked`: mining rewards); nothing leaves before the listing.
contract OysBioRelease is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Kind {
        Sale, // private and public sale buyers: earn, leave first
        Open, // staked by a holder, or bought from the queue: earn, leave after the sale buyers
        Other // every other allocation: earn nothing here, leave after the sale buyers
    }

    struct Grant {
        address owner;
        Kind kind;
        uint16 initialBps; // part released on the start day
        uint16 parts; // equal daily parts for the rest; 0 only if everything is released on the start day
        uint32 startDay; // days after the listing
        uint128 amount;
    }

    /// @dev What the admin will load. hash: from 0, for every grant in order, keccak256(abi.encode(hash, grant)).
    struct Plan {
        uint256 count;
        uint256 total;
        bytes32 hash;
        uint256 rewards; // OYS in the reward pool at the opening, at least
    }

    struct Position {
        address owner;
        Kind kind;
        uint16 initialBps;
        uint16 parts;
        uint32 startDay;
        uint128 balance; // all OYS in the position, rewards included
        uint128 granted; // the grant it started with (0 for an open position)
        uint128 queued; // part of the balance that waits in the queue
        uint128 earned; // rewards added so far
        uint256 index; // reward index of the last update
    }

    struct Request {
        uint256 position;
        uint128 amount; // still waiting
        uint128 ask; // dollars (6 decimals) for one OYS, at least MIN_ASK; 0 = not for sale
    }

    string public constant VERSION = "1.3.0";
    uint256 public constant APR_BPS = 700;
    uint256 public constant MIN_ASK = 600_000;
    /// @notice While a sale buyer waits at this price or less, nobody else's request can be bought.
    uint256 public constant FIRST_ASK = 2 * MIN_ASK;
    uint256 public constant MIN_REQUEST = 10 ether;
    uint256 public constant MAX_LISTING_DELAY = 90 days;
    /// @notice After this time without a readable dollar the gate is open.
    uint256 public constant BROKEN_DOLLAR_DELAY = 30 days;
    uint256 private constant ONE = 1e18;
    uint256 private constant RAY = 1e27;
    uint256 private constant PUSH_GAS = 50_000;
    uint256 private constant AUTO_STEPS = 5;
    uint256 private constant MIN_SKIPS = 50; // places without a request that one call may pass
    uint256 private constant MAINNET_CHAIN_ID = 69797;

    /// @notice All OYS that exist (Mainnet: 100,000,000). What is not here or in the reserve counts as outside.
    uint256 public immutable supply;
    /// @notice Seconds of one release day. 86,400; a testnet trial may use less to see all 18 months in an hour.
    uint256 public immutable day;
    IPriceReserve public immutable reserve;
    IERC20 public immutable usd;
    address public immutable admin;
    address public immutable guardian;
    uint256 public immutable planCount;
    uint256 public immutable planTotal;
    bytes32 public immutable planHash;
    uint256 public immutable planRewards;
    uint256 private immutable _ratePerSecond; // RAY

    uint64 public listingAt; // 0 until opened
    bool public paused;
    uint64 private _lastAccrual;
    uint64 public brokenSince; // since when the capacity of the reserve cannot be read (0 = it can)
    uint256 public rewardPool;
    uint256 public assigned; // sum of the grants loaded
    bytes32 public loadedHash; // hash of the grants loaded, as in Plan
    uint256 private _booked; // OYS here that belong to a position, the reward pool or `owed`
    uint256 public earning; // sum of the balances that earn
    uint256 public index;
    uint256 public owedTotal; // released, but the owner's contract refused the transfer
    uint256 public rewardsPaid;

    Position[] private _positions;
    Request[] private _requests;
    uint256[][2] private _queue; // request ids: 0 = sale buyers, 1 = everybody else
    uint256[2] public head;
    uint256[2] public waiting; // OYS waiting per queue
    uint256 public waitingFirst; // sale OYS waiting at FIRST_ASK or less
    mapping(address => uint256[]) private _positionsOf;
    mapping(address => uint256) private _openPosition; // id + 1
    mapping(address => uint256) public owed;

    event Granted(uint256 indexed position, address indexed owner, Kind kind, uint256 amount, uint256 initialBps, uint256 startDay, uint256 parts);
    event Opened(uint256 listingAt, uint256 outside, uint256 capacity);
    event RewardsFunded(address indexed from, uint256 amount);
    event Staked(uint256 indexed position, address indexed owner, uint256 amount);
    event PaidStaked(uint256 indexed from, uint256 indexed to, address indexed account, uint256 amount);
    event ExitRequested(uint256 indexed request, uint256 indexed position, uint256 amount, uint256 ask);
    event ExitCancelled(uint256 indexed request, uint256 amount);
    event AskChanged(uint256 indexed request, uint256 ask);
    event Exited(uint256 indexed request, uint256 indexed position, address indexed owner, uint256 amount, bool delivered);
    event QueueBought(uint256 indexed request, address indexed seller, address indexed buyer, uint256 amount, uint256 usdPaid);
    event OwedWithdrawn(address indexed owner, address indexed to, uint256 amount);
    event Paused(bool paused);

    error ZeroAddress();
    error ZeroAmount();
    error BadConfig(string what);
    error NotAdmin(address caller);
    error NotGuardian(address caller);
    error AlreadyOpen();
    error NotOpen();
    error WrongPlace(uint256 from, uint256 loaded);
    error NotThePlan();
    error GateClosed(uint256 outside, uint256 capacity);
    error EnforcedPause();
    error NotOwner(address caller);
    error NotAvailable(uint256 wanted, uint256 available);
    error RequestTooSmall(uint256 amount, uint256 min);
    error StakeTooSmall(uint256 amount, uint256 min);
    error AskTooLow(uint256 ask, uint256 min);
    error OnlyAllocations();
    error BoughtTooLittle(uint256 bought, uint256 min);
    error MoreGasNeeded();
    error TransferFailed();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    constructor(uint256 supply_, uint256 day_, address reserve_, address admin_, address guardian_, Plan memory plan) {
        if (reserve_ == address(0) || admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (plan.count == 0 || plan.total + plan.rewards > supply_) revert BadConfig("plan");
        if (day_ == 0 || day_ > 1 days || (block.chainid == MAINNET_CHAIN_ID && day_ != 1 days)) revert BadConfig("day");
        supply = supply_;
        day = day_;
        reserve = IPriceReserve(reserve_);
        usd = IERC20(IPriceReserve(reserve_).usd());
        admin = admin_;
        guardian = guardian_;
        planCount = plan.count;
        planTotal = plan.total;
        planHash = plan.hash;
        planRewards = plan.rewards;
        _ratePerSecond = (RAY * APR_BPS) / 10_000 / (365 * day_);
    }

    // ---- before the listing ----

    /// @notice Loads the next grants of the plan. `from` is the number loaded so far, so a batch can neither be loaded twice
    /// nor out of order. With the last one, number, total and hash must be those of the plan; before that no OYS are
    /// accepted, so a wrong list never holds coins: make a new contract. A grant can never be changed.
    function grant(uint256 from, Grant[] calldata list) external onlyAdmin {
        if (from != _positions.length) revert WrongPlace(from, _positions.length);
        uint256 sum = assigned;
        bytes32 hash = loadedHash;
        for (uint256 i; i < list.length; ++i) {
            Grant calldata g = list[i];
            if (g.owner == address(0)) revert ZeroAddress();
            if (g.amount == 0) revert ZeroAmount();
            if (g.kind == Kind.Open || g.initialBps > 10_000 || (g.parts == 0) != (g.initialBps == 10_000)) revert BadConfig("grant");
            sum += g.amount;
            hash = keccak256(abi.encode(hash, g));
            uint256 id = _newPosition(g.owner, g.kind);
            Position storage p = _positions[id];
            p.initialBps = g.initialBps;
            p.parts = g.parts;
            p.startDay = g.startDay;
            p.balance = g.amount;
            p.granted = g.amount;
            if (g.kind == Kind.Sale) earning += g.amount;
            emit Granted(id, g.owner, g.kind, g.amount, g.initialBps, g.startDay, g.parts);
        }
        assigned = sum;
        loadedHash = hash;
        if (loaded() && (_positions.length != planCount || sum != planTotal || hash != planHash)) revert NotThePlan();
    }

    /// @notice Whether exactly the grants of the plan are here. Only then may the OYS come.
    function loaded() public view returns (bool) {
        return _positions.length >= planCount;
    }

    /// @dev Between the last grant and the opening the allocations may be sent here; after it `fundRewards` takes coins. A node
    /// release that writes balances does not ask this function: it may only be planned once `loaded` is true.
    receive() external payable {
        if (listingAt != 0) revert AlreadyOpen();
        if (!loaded()) revert NotThePlan();
    }

    /// @notice Fixes the listing time, once. Refused if the plan is not loaded or not covered, reward pool included, or if
    /// the OYS outside are already more than pool and reserve can take. What is here beyond the plan goes to the reward pool:
    /// the grants are exactly the plan, so more coins can only be a gift, and refusing them would let anybody block the opening.
    function open(uint64 listingAt_) external onlyAdmin {
        if (listingAt != 0) revert AlreadyOpen();
        if (listingAt_ < block.timestamp || listingAt_ > block.timestamp + MAX_LISTING_DELAY) revert BadConfig("listing");
        if (!loaded()) revert NotThePlan();
        if (address(this).balance < planTotal + planRewards) revert BadConfig("not covered");
        _booked = address(this).balance;
        rewardPool = address(this).balance - planTotal;
        emit RewardsFunded(msg.sender, rewardPool);
        uint256 out = outside();
        uint256 cap = reserve.capacity();
        if (out > cap) revert GateClosed(out, cap);
        listingAt = listingAt_;
        _lastAccrual = listingAt_;
        emit Opened(listingAt_, out, cap);
    }

    /// @notice Adds to the pool that pays the 7% a year. Anyone may; it never comes back out except as rewards. OYS that came
    /// here without a call (put into the balance by a node release, for example) go to the pool with it.
    function fundRewards() external payable nonReentrant {
        if (listingAt == 0) revert NotOpen();
        uint256 amount = address(this).balance - _booked;
        if (amount == 0) revert ZeroAmount();
        _accrue();
        _booked += amount;
        rewardPool += amount;
        emit RewardsFunded(msg.sender, amount);
    }

    function setPaused(bool on) external {
        if (msg.sender != guardian) revert NotGuardian(msg.sender);
        paused = on;
        emit Paused(on);
    }

    // ---- staking ----

    function stake() external payable returns (uint256 id) {
        return stakeFor(msg.sender);
    }

    /// @notice Stakes OYS for `account`. A new position starts with at least MIN_REQUEST (10 OYS); an existing one takes
    /// any amount. So the once-per-position exception for less than 10 OYS (requestExit) costs 10 OYS of capital per
    /// position and cannot fill the queue with dust from fresh addresses (audit SC5, 23 December 2026).
    function stakeFor(address account) public payable nonReentrant returns (uint256 id) {
        if (paused) revert EnforcedPause();
        if (listingAt == 0) revert NotOpen();
        if (account == address(0)) revert ZeroAddress();
        if (msg.value == 0) revert ZeroAmount();
        _checkNewOpen(account, msg.value);
        _accrue();
        _booked += msg.value;
        id = _addOpen(account, msg.value);
        emit Staked(id, account, msg.value);
    }

    /// @notice Pays released tokens of an allocation (Kind.Other) to `account` without taking them out: they go on staked, in
    /// the account's name. Mining and validator rewards, grants and airdrops are paid this way, so they need no room at the
    /// gate. Sale buyers and holders cannot pass staked tokens on: they leave through the queue or sell in it.
    function payStaked(uint256 id, address account, uint256 amount) external nonReentrant returns (uint256 to) {
        Position storage p = _own(id);
        if (p.kind != Kind.Other) revert OnlyAllocations();
        if (listingAt == 0) revert NotOpen();
        if (account == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        _accrue();
        uint256 can = _available(p);
        if (amount > can) revert NotAvailable(amount, can);
        p.balance -= uint128(amount);
        to = _addOpen(account, amount);
        emit PaidStaked(id, to, account, amount);
    }

    // ---- leaving ----

    /// @notice Asks for released tokens. If the gate has room they arrive at once, otherwise the request waits its turn and
    /// keeps earning. `amount` = max uint256 asks for everything released; `ask` is the price, in dollars with 6 decimals for
    /// one OYS and at least $0.60, at which a buyer may take the tokens while they wait (0 = they are not for sale).
    function requestExit(uint256 id, uint256 amount, uint256 ask) external nonReentrant returns (uint256 request) {
        Position storage p = _own(id);
        if (!_listed()) revert NotOpen();
        _accrue();
        _settle(p);
        uint256 can = _available(p);
        if (amount == type(uint256).max) amount = can;
        if (amount == 0) revert ZeroAmount();
        if (amount > can) revert NotAvailable(amount, can);
        // less than the minimum only to empty a position, and only once at a time
        if (amount < MIN_REQUEST && (amount != can || p.queued != 0)) revert RequestTooSmall(amount, MIN_REQUEST);
        _checkAsk(ask);
        uint256 q = p.kind == Kind.Sale ? 0 : 1;
        request = _requests.length;
        _requests.push(Request({position: id, amount: uint128(amount), ask: uint128(ask)}));
        _queue[q].push(request);
        p.queued += uint128(amount);
        waiting[q] += amount;
        if (_first(p, ask)) waitingFirst += amount;
        emit ExitRequested(request, id, amount, ask);
        _process(AUTO_STEPS);
    }

    /// @notice Takes a waiting request back; the tokens were staked all the time and stay so.
    function cancelExit(uint256 request) external nonReentrant {
        Request storage r = _requests[request];
        Position storage p = _own(r.position);
        uint256 amount = r.amount;
        if (amount == 0) revert ZeroAmount();
        r.amount = 0;
        p.queued -= uint128(amount);
        waiting[p.kind == Kind.Sale ? 0 : 1] -= amount;
        if (_first(p, r.ask)) waitingFirst -= amount;
        emit ExitCancelled(request, amount);
    }

    /// @notice Offers a waiting request at another price, or no longer (0).
    function setAsk(uint256 request, uint256 ask) external nonReentrant {
        Request storage r = _requests[request];
        Position storage p = _own(r.position);
        _checkAsk(ask);
        _setAsk(request, r, p, ask);
    }

    /// @notice Serves the queue as far as the gate allows, at most `maxSteps` requests. Places of requests that were
    /// cancelled or bought are passed on the way (50, or `maxSteps` if that is more). Anyone may call it.
    function process(uint256 maxSteps) external nonReentrant returns (uint256 released) {
        _accrue();
        return _process(maxSteps);
    }

    /// @notice Buys waiting tokens from their owners, in the order given, up to `amount` OYS. Requests that are gone, not for
    /// sale or dearer than `maxAsk` (dollars with 6 decimals for one OYS) are passed over; less than `minBought` OYS in all is
    /// refused. The tokens stay staked, in the buyer's name. A request whose owner cannot be paid (an address the dollar
    /// refuses) is not offered any more, and the purchase goes on with the next one. A request of another allocation or of
    /// a holder is passed over as well while a sale buyer waits at $1.20 or less (sale buyers sell first), so one such
    /// request in the list never undoes the purchases before it (audit SC6). A buyer without a position yet must buy at
    /// least MIN_REQUEST (SC5).
    function buyFromQueue(uint256[] calldata requests, uint256 amount, uint256 maxAsk, uint256 minBought) external nonReentrant returns (uint256 bought, uint256 usdPaid) {
        if (paused) revert EnforcedPause();
        _accrue();
        for (uint256 i; i < requests.length && bought < amount; ++i) {
            (uint256 take, uint256 cost) = _buy(requests[i], amount - bought, maxAsk);
            bought += take;
            usdPaid += cost;
        }
        if (bought < minBought) revert BoughtTooLittle(bought, minBought);
        if (bought != 0) _checkNewOpen(msg.sender, bought);
        if (bought != 0) emit Staked(_addOpen(msg.sender, bought), msg.sender, bought);
    }

    function _buy(uint256 request, uint256 most, uint256 maxAsk) internal returns (uint256 take, uint256 cost) {
        Request storage r = _requests[request];
        Position storage p = _positions[r.position];
        take = Math.min(r.amount, most);
        if (take == 0 || r.ask == 0 || r.ask > maxAsk) return (0, 0);
        if (p.kind != Kind.Sale && waitingFirst != 0) return (0, 0); // sale buyers sell first: passed over (SC6)
        cost = Math.mulDiv(take, r.ask, ONE, Math.Rounding.Ceil);
        // through this contract, so that a failure is the owner's and not the buyer's
        usd.safeTransferFrom(msg.sender, address(this), cost);
        if (!usd.trySafeTransfer(p.owner, cost)) {
            usd.safeTransfer(msg.sender, cost);
            _setAsk(request, r, p, 0);
            return (0, 0);
        }
        _take(p, r, take);
        emit QueueBought(request, p.owner, msg.sender, take, cost);
    }

    /// @notice For owners whose contract refused the transfer: sends what is owed to `to`. This is the claim-to path of
    /// the contract (audit SC9): an owner (a Safe, say) that cannot or will not take plain OYS still gets its released
    /// tokens out to another address, and an allocation can also be paid on staked with payStaked.
    function withdrawOwed(address payable to) external nonReentrant {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        owed[msg.sender] = 0;
        owedTotal -= amount;
        _booked -= amount;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit OwedWithdrawn(msg.sender, to, amount);
    }

    // ---- views ----

    /// @notice OYS that are neither here nor in the price reserve: wallets, other contracts and the pool.
    function outside() public view returns (uint256) {
        uint256 inside = address(this).balance - owedTotal + address(reserve).balance;
        return inside >= supply ? 0 : supply - inside;
    }

    /// @notice OYS that may leave staking now.
    function room() public view returns (uint256) {
        (, uint256 left) = _room();
        return left;
    }

    /// @notice Days since the listing (0 on the listing day and before it).
    function today() public view returns (uint256) {
        return _listed() ? (block.timestamp - listingAt) / day : 0;
    }

    function positionCount() external view returns (uint256) {
        return _positions.length;
    }

    function positionsOf(address account) external view returns (uint256[] memory) {
        return _positionsOf[account];
    }

    function position(uint256 id) external view returns (Position memory) {
        return _positions[id];
    }

    function requestCount() external view returns (uint256) {
        return _requests.length;
    }

    function requestAt(uint256 id) external view returns (Request memory) {
        return _requests[id];
    }

    function queueLength(uint256 q) external view returns (uint256) {
        return _queue[q].length;
    }

    /// @notice Request ids of queue `q` from place `from`, at most `max`. Entries with amount 0 are done or cancelled.
    function queueSlice(uint256 q, uint256 from, uint256 max) external view returns (uint256[] memory ids) {
        uint256 n = _queue[q].length;
        if (from >= n) return ids;
        ids = new uint256[](Math.min(max, n - from));
        for (uint256 i; i < ids.length; ++i) ids[i] = _queue[q][from + i];
    }

    /// @notice Part of the grant released so far.
    function releasedOf(uint256 id) external view returns (uint256) {
        return _released(_positions[id]);
    }

    /// @notice Rewards earned since the position was last updated.
    function pendingRewards(uint256 id) public view returns (uint256) {
        Position storage p = _positions[id];
        if (p.kind == Kind.Other) return 0;
        (uint256 delta,) = _nextIndex();
        return Math.mulDiv(p.balance, index + delta - p.index, RAY);
    }

    /// @notice What the owner can ask for now, rewards included.
    function availableOf(uint256 id) external view returns (uint256) {
        return _available(_positions[id]) + pendingRewards(id);
    }

    // ---- internal ----

    function _own(uint256 id) internal view returns (Position storage p) {
        p = _positions[id];
        if (p.owner != msg.sender) revert NotOwner(msg.sender);
    }

    /// @dev Whether a request of this position at this price comes before everybody else's when tokens are bought.
    function _first(Position storage p, uint256 ask) internal view returns (bool) {
        return p.kind == Kind.Sale && ask != 0 && ask <= FIRST_ASK;
    }

    /// @dev A new open position starts with at least MIN_REQUEST. payStaked is not checked: only the owner of an allocation
    /// calls it, and mining or validator rewards paid staked may be small.
    function _checkNewOpen(address account, uint256 amount) internal view {
        if (_openPosition[account] == 0 && amount < MIN_REQUEST) revert StakeTooSmall(amount, MIN_REQUEST);
    }

    function _checkAsk(uint256 ask) internal pure {
        if ((ask != 0 && ask < MIN_ASK) || ask > type(uint128).max) revert AskTooLow(ask, MIN_ASK);
    }

    function _setAsk(uint256 request, Request storage r, Position storage p, uint256 ask) internal {
        if (_first(p, r.ask)) waitingFirst -= r.amount;
        if (_first(p, ask)) waitingFirst += r.amount;
        r.ask = uint128(ask);
        emit AskChanged(request, ask);
    }

    function _listed() internal view returns (bool) {
        return listingAt != 0 && block.timestamp >= listingAt;
    }

    function _newPosition(address owner, Kind kind) internal returns (uint256 id) {
        id = _positions.length;
        Position storage p = _positions.push();
        p.owner = owner;
        p.kind = kind;
        p.index = index;
        _positionsOf[owner].push(id);
    }

    function _addOpen(address account, uint256 amount) internal returns (uint256 id) {
        id = _openPosition[account];
        if (id == 0) {
            id = _newPosition(account, Kind.Open);
            _openPosition[account] = id + 1;
        } else {
            --id;
        }
        Position storage p = _positions[id];
        _settle(p);
        p.balance += uint128(amount);
        earning += amount;
    }

    function _released(Position storage p) internal view returns (uint256) {
        uint256 first = (uint256(p.granted) * p.initialBps) / 10_000;
        // between the opening and the listing: only the first part of an allocation that starts on the listing day
        if (!_listed()) return listingAt != 0 && p.kind == Kind.Other && p.startDay == 0 ? first : 0;
        uint256 d = today();
        if (d < p.startDay) return 0;
        d -= p.startDay;
        if (d >= p.parts) return p.granted;
        return first + ((p.granted - first) * d) / p.parts;
    }

    function _available(Position storage p) internal view returns (uint256) {
        return uint256(p.balance) - (p.granted - _released(p)) - p.queued;
    }

    /// @dev The index grows by the yearly rate, but never by more than the reward pool can pay to everything that earns.
    function _nextIndex() internal view returns (uint256 delta, uint256 due) {
        if (!_listed() || earning == 0 || rewardPool == 0) return (0, 0);
        delta = (block.timestamp - _lastAccrual) * _ratePerSecond;
        due = Math.mulDiv(earning, delta, RAY, Math.Rounding.Ceil);
        if (due > rewardPool) {
            due = rewardPool;
            delta = Math.mulDiv(due, RAY, earning);
        }
    }

    function _accrue() internal {
        if (!_listed()) return;
        (uint256 delta, uint256 due) = _nextIndex();
        index += delta;
        rewardPool -= due;
        _lastAccrual = uint64(block.timestamp);
    }

    function _settle(Position storage p) internal {
        if (p.kind != Kind.Other) {
            uint256 r = Math.mulDiv(p.balance, index - p.index, RAY);
            p.balance += uint128(r);
            p.earned += uint128(r);
            earning += r;
            rewardsPaid += r;
        }
        p.index = index;
    }

    /// @dev Takes `amount` out of a waiting request and its position.
    function _take(Position storage p, Request storage r, uint256 amount) internal {
        _settle(p);
        r.amount -= uint128(amount);
        p.queued -= uint128(amount);
        p.balance -= uint128(amount);
        waiting[p.kind == Kind.Sale ? 0 : 1] -= amount;
        if (_first(p, r.ask)) waitingFirst -= amount;
        if (p.kind != Kind.Other) earning -= amount;
    }

    /// @dev If the reserve cannot tell (its dollar is broken): nothing for 30 days from the first time that was noticed, then
    /// no limit. Too little gas is not a broken dollar: a call gets 63/64 of it, so with this much left it had over 500,000.
    function _room() internal view returns (bool ok, uint256 left) {
        uint256 cap;
        try reserve.capacity() returns (uint256 c) {
            (ok, cap) = (true, c);
        } catch {
            if (gasleft() < 20_000) revert MoreGasNeeded();
            if (brokenSince != 0 && block.timestamp >= brokenSince + BROKEN_DOLLAR_DELAY) cap = type(uint256).max;
        }
        uint256 out = outside();
        left = cap > out ? cap - out : 0;
    }

    function _process(uint256 steps) internal returns (uint256 released) {
        (bool ok, uint256 left) = _room();
        if (ok != (brokenSince == 0)) brokenSince = ok ? 0 : uint64(block.timestamp);
        uint256 skips = Math.max(steps, MIN_SKIPS);
        for (uint256 q; q < 2; ++q) {
            uint256 h = head[q];
            uint256 n = _queue[q].length;
            while (h < n) {
                uint256 id = _queue[q][h];
                Request storage r = _requests[id];
                if (r.amount == 0) {
                    if (skips == 0) break;
                    --skips; // cancelled or bought
                    ++h;
                    continue;
                }
                if (steps == 0 || left == 0) break;
                --steps;
                uint256 amount = Math.min(r.amount, left);
                if (amount == r.amount) ++h;
                left -= amount;
                released += amount;
                _release(id, r, amount);
            }
            head[q] = h;
            if (h < n) break; // the second queue only when nobody waits in the first
        }
    }

    function _release(uint256 id, Request storage r, uint256 amount) internal {
        Position storage p = _positions[r.position];
        address owner = p.owner;
        _take(p, r, amount);
        _booked -= amount;
        if (gasleft() < PUSH_GAS + PUSH_GAS / 10) revert MoreGasNeeded();
        bool ok;
        assembly ("memory-safe") {
            ok := call(PUSH_GAS, owner, amount, 0, 0, 0, 0) // what it answers is not copied: that could use up all the gas
        }
        if (!ok) {
            owed[owner] += amount;
            owedTotal += amount;
            _booked += amount;
        }
        emit Exited(id, r.position, owner, amount, ok);
    }
}
