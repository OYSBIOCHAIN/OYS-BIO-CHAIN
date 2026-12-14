// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "oz54/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";
import {Math} from "oz54/utils/math/Math.sol";

interface IReservePair is IERC20 {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function kLast() external view returns (uint256);
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external;
}

interface IReserveWoys is IERC20 {
    function withdraw(uint256 amount) external;
}

/// @title OysBio price reserve (tokenomics v3)
/// @notice Holds dollars (a 6-decimal stablecoin) and the project's pool tokens, and has three jobs:
///  - it buys OYS from anyone at $0.50 (`sell`), as long as it has dollars;
///  - it buys in the pool itself whenever the pool price is under $0.50 (`defend`, anyone may call it);
///  - it sells the OYS it bought at $0.60 (`buy`) and the rest of the liquidity allocation at $0.80 (`buyRefill`), and
///    the dollars stay here.
/// There is no owner and no withdrawal function: dollars leave only against OYS, at $0.50 each, and the pool tokens
/// never leave. `capacity()` is the number of OYS that the pool and the reserve together can take without the pool price
/// going under $0.50; OysBioRelease never lets more than that out of staking.
/// All prices are in the stablecoin: if that coin loses its value, so does the floor; if its issuer freezes it, nothing here
/// can be sold or defended. So that a worthless coin cannot empty the reserve, at most `dailyLimit` OYS are sold a day
/// (UTC, both prices together), and the guardian can pause these sales. The guardian can do nothing else: the purchases at
/// $0.50, `defend` and the exits from staking cannot be paused.
contract OysBioPriceReserve is ReentrancyGuard {
    using SafeERC20 for IERC20;

    string public constant VERSION = "1.1.0";
    uint256 private constant ONE = 1e18;
    /// @notice Dollars (6 decimals) the reserve pays for one OYS, and the pool price it defends.
    uint256 public constant FLOOR_PRICE = 500_000;
    /// @notice The most one OYS can cost the reserve: $0.50 in the pool plus the 0.30% pool fee, rounded up. `capacity()`
    /// divides the dollars by this, so it never counts on more than the reserve can really take.
    uint256 public constant COST_PRICE = 501_600;
    uint256 public constant RESALE_PRICE = 600_000;
    uint256 public constant REFILL_PRICE = 800_000;

    IERC20 public immutable usd;
    IReserveWoys public immutable woys;
    IReservePair public immutable pair;
    bool private immutable _oysIsToken0;
    address public immutable guardian;
    /// @notice The most OYS sold in one day (UTC).
    uint256 public immutable dailyLimit;

    /// @notice OYS of the liquidity allocation kept here, sold only at `REFILL_PRICE`.
    uint256 public refill;
    bool public paused; // only the sales, `buy` and `buyRefill`
    mapping(uint256 utcDay => uint256 oys) public soldOn;

    event Bought(address indexed seller, uint256 oys, uint256 usdPaid);
    event Sold(address indexed buyer, uint256 oys, uint256 usdPaid, bool fromRefill);
    event Defended(address indexed caller, uint256 usdPaid, uint256 oys);
    event RefillAdded(address indexed from, uint256 oys);
    event Paused(bool paused);

    error ZeroAddress();
    error BadPair();
    error BadDecimals();
    error ZeroAmount();
    error NotEnoughDollars(uint256 needed, uint256 available);
    error NotEnoughStock(uint256 wanted, uint256 available);
    error NotToday(uint256 wanted, uint256 left);
    error NotGuardian(address caller);
    error PriceLimit(uint256 usdAmount, uint256 limit);
    error TooExpensive();
    error UnexpectedTransfer();
    error TransferFailed();

    constructor(address usd_, address woys_, address pair_, address guardian_, uint256 dailyLimit_) {
        if (usd_ == address(0) || woys_ == address(0) || pair_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (dailyLimit_ == 0) revert ZeroAmount();
        if (IERC20Metadata(usd_).decimals() != 6) revert BadDecimals();
        usd = IERC20(usd_);
        woys = IReserveWoys(woys_);
        pair = IReservePair(pair_);
        guardian = guardian_;
        dailyLimit = dailyLimit_;
        address t0 = IReservePair(pair_).token0();
        address t1 = IReservePair(pair_).token1();
        _oysIsToken0 = t0 == woys_;
        if (!((t0 == woys_ && t1 == usd_) || (t0 == usd_ && t1 == woys_))) revert BadPair();
    }

    /// @dev Only unwrapped WOYS comes in as a plain transfer; OYS for sale comes through `sell` or `addRefill`.
    receive() external payable {
        if (msg.sender != address(woys)) revert UnexpectedTransfer();
    }

    /// @notice Stops and starts `buy` and `buyRefill`, nothing else.
    function setPaused(bool on) external {
        if (msg.sender != guardian) revert NotGuardian(msg.sender);
        paused = on;
        emit Paused(on);
    }

    // ---- trading ----

    /// @notice Sells OYS to the reserve at $0.50 each. `minUsd` guards against surprises only; the price never changes.
    function sell(uint256 minUsd) external payable nonReentrant returns (uint256 usdOut) {
        if (msg.value == 0) revert ZeroAmount();
        usdOut = Math.mulDiv(msg.value, FLOOR_PRICE, ONE);
        if (usdOut < minUsd) revert PriceLimit(usdOut, minUsd);
        uint256 have = usd.balanceOf(address(this));
        if (usdOut > have) revert NotEnoughDollars(usdOut, have);
        usd.safeTransfer(msg.sender, usdOut);
        emit Bought(msg.sender, msg.value, usdOut);
    }

    /// @notice Buys OYS that the reserve bought before, at $0.60 each.
    function buy(uint256 oys, uint256 maxUsd) external nonReentrant returns (uint256 usdIn) {
        uint256 stock = stockForSale();
        if (oys > stock) revert NotEnoughStock(oys, stock);
        usdIn = _sellTo(oys, RESALE_PRICE, maxUsd, false);
    }

    /// @notice Buys OYS of the liquidity allocation at $0.80 each.
    function buyRefill(uint256 oys, uint256 maxUsd) external nonReentrant returns (uint256 usdIn) {
        if (oys > refill) revert NotEnoughStock(oys, refill);
        refill -= oys;
        usdIn = _sellTo(oys, REFILL_PRICE, maxUsd, true);
    }

    /// @notice Puts OYS of the liquidity allocation here, to be sold at $0.80 and not under it.
    function addRefill() external payable {
        if (msg.value == 0) revert ZeroAmount();
        refill += msg.value;
        emit RefillAdded(msg.sender, msg.value);
    }

    /// @notice If the pool price is under $0.50, buys in the pool until it is $0.50 again (or the dollars are used up).
    /// Anyone may call it, at any time; it does nothing while the price is at or above $0.50.
    function defend() external nonReentrant returns (uint256 usdIn, uint256 oys) {
        (uint256 x, uint256 y) = poolReserves();
        uint256 t = Math.mulDiv(x, FLOOR_PRICE, ONE); // what the pool's OYS is worth at $0.50
        if (t <= y || y == 0) return (0, 0);
        // dollars d with (y + d) / (x - out(d)) = $0.50, where out(d) is the pool's own formula with its 0.30% fee
        usdIn = (Math.sqrt(9 * y * y + 3_988_000 * y * t) - 1997 * y) / 1994;
        uint256 have = usd.balanceOf(address(this));
        if (usdIn > have) usdIn = have;
        oys = (usdIn * 997 * x) / (y * 1000 + usdIn * 997);
        if (oys == 0) return (0, 0);
        if (usdIn * ONE > oys * COST_PRICE) revert TooExpensive();
        usd.safeTransfer(address(pair), usdIn);
        (uint256 out0, uint256 out1) = _oysIsToken0 ? (oys, uint256(0)) : (uint256(0), oys);
        pair.swap(out0, out1, address(this), "");
        woys.withdraw(oys);
        emit Defended(msg.sender, usdIn, oys);
    }

    // ---- views ----

    /// @notice OYS the reserve bought and now offers at $0.60.
    function stockForSale() public view returns (uint256) {
        return address(this).balance - refill;
    }

    /// @notice OYS that can still be sold today (UTC), at both prices together; 0 while the sales are paused.
    function leftToday() public view returns (uint256) {
        return paused ? 0 : dailyLimit - soldOn[block.timestamp / 1 days];
    }

    function poolReserves() public view returns (uint256 oys, uint256 dollars) {
        (uint112 r0, uint112 r1,) = pair.getReserves();
        (oys, dollars) = _oysIsToken0 ? (uint256(r0), uint256(r1)) : (uint256(r1), uint256(r0));
    }

    /// @notice Pool price: dollars (6 decimals) for one OYS.
    function poolPrice() external view returns (uint256) {
        (uint256 x, uint256 y) = poolReserves();
        return x == 0 ? 0 : Math.mulDiv(y, ONE, x);
    }

    /// @notice The most OYS that may be outside staking (in wallets, other contracts and the pool itself) while every one
    /// of them can still be sold without the pool price going under $0.50.
    /// Pool part: a pool with x OYS and y dollars holds sqrt(x * y / 0.50) OYS when its price is $0.50. Trades do not
    /// change that number (the fee only raises it). Only the share of the pool whose tokens are locked here counts, less
    /// the pool tokens that the protocol fee has earned and not minted yet, so adding or removing other people's
    /// liquidity cannot move it.
    function capacity() public view returns (uint256) {
        return poolCapacity() + Math.mulDiv(usd.balanceOf(address(this)), ONE, COST_PRICE);
    }

    function poolCapacity() public view returns (uint256) {
        uint256 lp = pair.balanceOf(address(this));
        uint256 supply = pair.totalSupply();
        if (lp == 0 || supply == 0) return 0;
        (uint256 x, uint256 y) = poolReserves();
        uint256 last = Math.sqrt(pair.kLast());
        uint256 root = Math.sqrt(x * y);
        if (last != 0 && root > last) supply += Math.mulDiv(supply, root - last, 5 * root + last, Math.Rounding.Ceil);
        return Math.mulDiv(Math.sqrt(Math.mulDiv(x * y, ONE, FLOOR_PRICE)), lp, supply);
    }

    // ---- internal ----

    function _sellTo(uint256 oys, uint256 price, uint256 maxUsd, bool fromRefill) internal returns (uint256 usdIn) {
        if (oys == 0) revert ZeroAmount();
        uint256 left = leftToday();
        if (oys > left) revert NotToday(oys, left);
        soldOn[block.timestamp / 1 days] += oys;
        usdIn = Math.mulDiv(oys, price, ONE, Math.Rounding.Ceil);
        if (usdIn > maxUsd) revert PriceLimit(usdIn, maxUsd);
        usd.safeTransferFrom(msg.sender, address(this), usdIn);
        (bool ok,) = msg.sender.call{value: oys}("");
        if (!ok) revert TransferFailed();
        emit Sold(msg.sender, oys, usdIn, fromRefill);
    }
}
