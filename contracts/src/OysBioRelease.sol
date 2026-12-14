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

/// @title OysBio release (tokenomics v3, testnet trial)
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
///  - While a request waits it can be bought: a buyer pays the owner directly, at the owner's price and never under
///    $0.60, and the tokens stay staked in the buyer's name, so nothing reaches the market. Sale buyers sell first here
///    too, as long as they ask no more than $1.20.
/// The admin only loads the grants and then opens the contract once; before that nothing can leave it. After that the only
/// role left is the guardian, who can pause new stakes and purchases; requests, exits and cancellations cannot be paused.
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
        uint16 parts; // equal daily parts for the rest (0 = everything on the start day)
        uint32 startDay; // days after the listing
        uint128 amount;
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
        uint128 ask; // dollars (6 decimals) for one OYS, at least MIN_ASK
    }

    string public constant VERSION = "1.1.0";
    uint256 public constant APR_BPS = 700;
    uint256 public constant MIN_ASK = 600_000;
    /// @notice While a sale buyer waits at this price or less, nobody else's request can be bought.
    uint256 public constant FIRST_ASK = 2 * MIN_ASK;
    uint256 public constant MIN_REQUEST = 10 ether;
    uint256 public constant MAX_LISTING_DELAY = 90 days;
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
    uint256 private immutable _ratePerSecond; // RAY

    uint64 public listingAt; // 0 until opened
    bool public paused;
    uint64 private _lastAccrual;
    uint256 public rewardPool;
    uint256 public assigned; // before the opening: what the grants and the reward pool need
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
    error GateClosed(uint256 outside, uint256 capacity);
    error EnforcedPause();
    error NotOwner(address caller);
    error NotAvailable(uint256 wanted, uint256 available);
    error RequestTooSmall(uint256 amount, uint256 min);
    error AskTooLow(uint256 ask, uint256 min);
    error BuyersFirst();
    error PriceLimit(uint256 usdAmount, uint256 limit);
    error NothingBought();
    error MoreGasNeeded();
    error TransferFailed();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    constructor(uint256 supply_, uint256 day_, address reserve_, address admin_, address guardian_) {
        if (reserve_ == address(0) || admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (supply_ == 0) revert BadConfig("supply");
        if (day_ == 0 || day_ > 1 days || (block.chainid == MAINNET_CHAIN_ID && day_ != 1 days)) revert BadConfig("day");
        supply = supply_;
        day = day_;
        reserve = IPriceReserve(reserve_);
        usd = IERC20(IPriceReserve(reserve_).usd());
        admin = admin_;
        guardian = guardian_;
        _ratePerSecond = (RAY * APR_BPS) / 10_000 / (365 * day_);
    }

    // ---- before the listing ----

    /// @notice Loads grants. The OYS may come with the call or be here already; `open` checks that everything is covered.
    /// Only before the opening; a grant can never be changed.
    function grant(Grant[] calldata list) external payable onlyAdmin {
        if (listingAt != 0) revert AlreadyOpen();
        uint256 sum;
        for (uint256 i; i < list.length; ++i) {
            Grant calldata g = list[i];
            if (g.owner == address(0)) revert ZeroAddress();
            if (g.amount == 0) revert ZeroAmount();
            if (g.kind == Kind.Open || g.initialBps > 10_000) revert BadConfig("grant");
            sum += g.amount;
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
        assigned += sum;
    }

    /// @dev Before the opening the allocations may be sent here; afterwards a plain transfer would be lost, so it is refused.
    receive() external payable {
        if (listingAt != 0) revert AlreadyOpen();
    }

    /// @notice Fixes the listing time, once. Everything here that is not a grant becomes the reward pool. Refused if the
    /// grants are not covered, or if the OYS outside are already more than pool and reserve can take.
    function open(uint64 listingAt_) external onlyAdmin {
        if (listingAt != 0) revert AlreadyOpen();
        if (listingAt_ < block.timestamp || listingAt_ > block.timestamp + MAX_LISTING_DELAY) revert BadConfig("listing");
        if (address(this).balance < assigned) revert BadConfig("not covered");
        rewardPool = address(this).balance - assigned;
        emit RewardsFunded(msg.sender, rewardPool);
        uint256 out = outside();
        uint256 cap = reserve.capacity();
        if (out > cap) revert GateClosed(out, cap);
        listingAt = listingAt_;
        _lastAccrual = listingAt_;
        emit Opened(listingAt_, out, cap);
    }

    /// @notice Adds to the pool that pays the 7% a year. Anyone may; it never comes back out except as rewards.
    function fundRewards() external payable {
        if (msg.value == 0) revert ZeroAmount();
        if (listingAt == 0) revert NotOpen();
        _accrue();
        rewardPool += msg.value;
        emit RewardsFunded(msg.sender, msg.value);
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

    /// @notice Stakes OYS for `account`.
    function stakeFor(address account) public payable nonReentrant returns (uint256 id) {
        if (paused) revert EnforcedPause();
        if (listingAt == 0) revert NotOpen();
        if (account == address(0)) revert ZeroAddress();
        if (msg.value == 0) revert ZeroAmount();
        _accrue();
        id = _addOpen(account, msg.value);
        emit Staked(id, account, msg.value);
    }

    /// @notice Pays released tokens of your own position to `account` without taking them out: they go on staked, in the
    /// account's name. Mining and validator rewards, grants and airdrops are paid this way, so they need no room at the gate.
    function payStaked(uint256 id, address account, uint256 amount) external nonReentrant returns (uint256 to) {
        Position storage p = _own(id);
        if (listingAt == 0) revert NotOpen();
        if (account == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        _accrue();
        _settle(p);
        uint256 can = _available(p);
        if (amount > can) revert NotAvailable(amount, can);
        p.balance -= uint128(amount);
        if (p.kind != Kind.Other) earning -= amount;
        to = _addOpen(account, amount);
        emit PaidStaked(id, to, account, amount);
    }

    // ---- leaving ----

    /// @notice Asks for released tokens. If the gate has room they arrive at once, otherwise the request waits its turn and
    /// keeps earning. `amount` = max uint256 asks for everything released; `ask` is the price at which a buyer may take the
    /// tokens while they wait (0 = $0.60).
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
        if (ask == 0) ask = MIN_ASK;
        if (ask < MIN_ASK || ask > type(uint128).max) revert AskTooLow(ask, MIN_ASK);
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

    function setAsk(uint256 request, uint256 ask) external {
        Request storage r = _requests[request];
        Position storage p = _own(r.position);
        if (ask < MIN_ASK || ask > type(uint128).max) revert AskTooLow(ask, MIN_ASK);
        if (_first(p, r.ask)) waitingFirst -= r.amount;
        if (_first(p, ask)) waitingFirst += r.amount;
        r.ask = uint128(ask);
        emit AskChanged(request, ask);
    }

    /// @notice Serves the queue as far as the gate allows, at most `maxSteps` requests. Places of requests that were
    /// cancelled or bought are passed on the way (50, or `maxSteps` if that is more). Anyone may call it.
    function process(uint256 maxSteps) external nonReentrant returns (uint256 released) {
        _accrue();
        return _process(maxSteps);
    }

    /// @notice Buys waiting tokens straight from their owners, in the order given, up to `amount` OYS and `maxUsd` dollars.
    /// The tokens stay staked, in the buyer's name. Requests that are gone are skipped.
    function buyFromQueue(uint256[] calldata requests, uint256 amount, uint256 maxUsd) external nonReentrant returns (uint256 bought, uint256 usdPaid) {
        if (paused) revert EnforcedPause();
        _accrue();
        for (uint256 i; i < requests.length && bought < amount; ++i) {
            Request storage r = _requests[requests[i]];
            uint256 take = Math.min(r.amount, amount - bought);
            if (take == 0) continue;
            Position storage p = _positions[r.position];
            if (p.kind != Kind.Sale && waitingFirst != 0) revert BuyersFirst();
            uint256 cost = Math.mulDiv(take, r.ask, ONE, Math.Rounding.Ceil);
            _take(p, r, take);
            bought += take;
            usdPaid += cost;
            usd.safeTransferFrom(msg.sender, p.owner, cost);
            emit QueueBought(requests[i], p.owner, msg.sender, take, cost);
        }
        if (bought == 0) revert NothingBought();
        if (usdPaid > maxUsd) revert PriceLimit(usdPaid, maxUsd);
        uint256 id = _addOpen(msg.sender, bought);
        emit Staked(id, msg.sender, bought);
    }

    /// @notice For owners whose contract refused the transfer: sends what is owed to `to`.
    function withdrawOwed(address payable to) external nonReentrant {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        owed[msg.sender] = 0;
        owedTotal -= amount;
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
        uint256 cap = reserve.capacity();
        uint256 out = outside();
        return cap > out ? cap - out : 0;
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
        return p.kind == Kind.Sale && ask <= FIRST_ASK;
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

    function _process(uint256 steps) internal returns (uint256 released) {
        uint256 left = room();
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
        if (gasleft() < PUSH_GAS + PUSH_GAS / 10) revert MoreGasNeeded();
        (bool ok,) = owner.call{value: amount, gas: PUSH_GAS}("");
        if (!ok) {
            owed[owner] += amount;
            owedTotal += amount;
        }
        emit Exited(id, r.position, owner, amount, ok);
    }
}
