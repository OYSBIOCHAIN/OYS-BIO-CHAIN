// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

interface IOysBioMiningBoost {
    function boosts(address account) external view returns (uint32 bps, uint64 until);
    function setBoost(address account, uint256 bps, uint256 until) external;
    function maxBoostBps() external view returns (uint256);
}

/// @title OysBio mining booster shop
/// @notice Sells mining boosters: a booster multiplies the reward of its holder's own mining
/// solutions for a number of blocks. It earns nothing without mining, it does not raise what the
/// mining pool pays per epoch (boosted solutions count with their weight in the difficulty rule),
/// and it is not a claim on anything. Payment goes straight to the treasury; this contract holds
/// no money.
///
/// A booster is bought with the payment token (a stablecoin), or granted by the operator for a
/// payment made outside the chain (the reference of that payment is recorded in the event).
/// Buying the same booster again extends it; a stronger one replaces a weaker one from now; a
/// weaker one cannot be bought while a stronger one is running. Only the holder may replace its own
/// running booster: a gift for someone else may start or extend one, never cut a longer one short.
/// The operator grants at most `maxGrantsPerDay` boosters a day, and ownership moves in two steps
/// (OYS-272).
contract OysBioBoosterShop is ReentrancyGuard {
    using SafeERC20 for IERC20;

    string public constant VERSION = "1.1.0";
    uint256 public constant MAX_TIERS = 16;
    uint256 public constant MAX_DURATION_BLOCKS = 3_153_600; // 365 days of 10-second blocks or less
    uint256 public constant MAX_GRANTS_PER_DAY_LIMIT = 1000;

    struct Tier {
        uint256 price; // in payment-token units
        uint32 boostBps; // 10000 = 1x
        uint64 durationBlocks;
        bool active;
    }

    IOysBioMiningBoost public immutable mining;
    IERC20 public immutable paymentToken;

    address public owner;
    address public pendingOwner;
    uint256 public maxGrantsPerDay = 10; // operator grants per UTC day; the owner can change it
    mapping(uint256 => uint256) public grantsOnDay; // day number (timestamp / 1 days) => grants
    address public operator;
    address public treasury;
    bool public paused;
    Tier[] private _tiers;

    event Purchased(address indexed buyer, address indexed account, uint256 indexed tier, uint256 price, uint256 boostBps, uint256 until);
    event Granted(address indexed operator, address indexed account, uint256 indexed tier, uint256 boostBps, uint256 until, bytes32 paymentRef);
    event TierSet(uint256 indexed tier, uint256 price, uint256 boostBps, uint256 durationBlocks, bool active);
    event TreasuryChanged(address indexed previousTreasury, address indexed newTreasury);
    event OperatorChanged(address indexed previousOperator, address indexed newOperator);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event MaxGrantsPerDayChanged(uint256 previousLimit, uint256 newLimit);
    event Paused(address indexed by);
    event Unpaused(address indexed by);

    error ZeroAddress();
    error NotOwner(address caller);
    error NotOperator(address caller);
    error EnforcedPause();
    error UnknownTier(uint256 tier);
    error TierInactive(uint256 tier);
    error BadTier();
    error WeakerThanActive(uint256 activeBps, uint256 tierBps);
    error ReplacesBooster(address account, uint256 activeBps, uint256 tierBps);
    error GrantLimit(uint256 maxGrantsPerDay);
    error NotPendingOwner(address caller);
    error BadLimit();

    constructor(IOysBioMiningBoost mining_, IERC20 paymentToken_, address owner_, address operator_, address treasury_) {
        if (address(mining_) == address(0) || address(paymentToken_) == address(0) || owner_ == address(0) || treasury_ == address(0)) {
            revert ZeroAddress();
        }
        mining = mining_;
        paymentToken = paymentToken_;
        owner = owner_;
        operator = operator_;
        treasury = treasury_;
        emit OwnershipTransferred(address(0), owner_);
        emit OperatorChanged(address(0), operator_);
        emit TreasuryChanged(address(0), treasury_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner(msg.sender);
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert EnforcedPause();
        _;
    }

    // ---------------------------------------------------------------- views

    function tierCount() external view returns (uint256) {
        return _tiers.length;
    }

    function tier(uint256 id) public view returns (Tier memory) {
        if (id >= _tiers.length) revert UnknownTier(id);
        return _tiers[id];
    }

    function tiers() external view returns (Tier[] memory) {
        return _tiers;
    }

    /// @notice The booster `account` would have after buying tier `id` now.
    function quote(address account, uint256 id) public view returns (uint256 bps, uint256 until) {
        Tier memory t = tier(id);
        (uint32 curBps, uint64 curUntil) = mining.boosts(account);
        bool running = block.number < curUntil && curBps > 10_000;
        if (running && t.boostBps < curBps) revert WeakerThanActive(curBps, t.boostBps);
        bps = t.boostBps;
        until = running && t.boostBps == curBps ? uint256(curUntil) + t.durationBlocks : block.number + t.durationBlocks;
    }

    // ---------------------------------------------------------------- buying

    /// @notice Buy tier `id` for `account` (yourself or someone else), paying its price in the
    /// payment token to the treasury. Approve this contract for the price first.
    function buy(uint256 id, address account) external nonReentrant whenNotPaused returns (uint256 until) {
        if (account == address(0)) revert ZeroAddress();
        Tier memory t = tier(id);
        if (!t.active) revert TierInactive(id);
        uint256 bps;
        (bps, until) = quote(account, id); // refuses a weaker tier while a stronger one runs
        if (account != msg.sender) {
            (uint32 curBps, uint64 curUntil) = mining.boosts(account);
            if (block.number < curUntil && curBps > 10_000 && t.boostBps != curBps) revert ReplacesBooster(account, curBps, t.boostBps);
        }
        paymentToken.safeTransferFrom(msg.sender, treasury, t.price);
        mining.setBoost(account, bps, until);
        emit Purchased(msg.sender, account, id, t.price, bps, until);
    }

    /// @notice Grant tier `id` to `account` for a payment made outside the chain (bank transfer,
    /// another chain); `paymentRef` identifies that payment in the company's books.
    function grant(uint256 id, address account, bytes32 paymentRef) external whenNotPaused returns (uint256 until) {
        if (msg.sender != operator) revert NotOperator(msg.sender);
        if (account == address(0)) revert ZeroAddress();
        uint256 day = block.timestamp / 1 days;
        uint256 n = grantsOnDay[day] + 1;
        if (n > maxGrantsPerDay) revert GrantLimit(maxGrantsPerDay);
        grantsOnDay[day] = n;
        Tier memory t = tier(id);
        if (!t.active) revert TierInactive(id);
        uint256 bps;
        (bps, until) = quote(account, id);
        (uint32 curBps, uint64 curUntil) = mining.boosts(account);
        // OYS-858: a grant may upgrade a running booster, never cut it short
        if (block.number < curUntil && curBps > 10_000 && t.boostBps != curBps && until < curUntil) revert ReplacesBooster(account, curBps, t.boostBps);
        mining.setBoost(account, bps, until);
        emit Granted(msg.sender, account, id, bps, until, paymentRef);
    }

    // ---------------------------------------------------------------- owner

    function addTier(uint256 price, uint32 boostBps, uint64 durationBlocks) external onlyOwner returns (uint256 id) {
        if (_tiers.length >= MAX_TIERS) revert BadTier();
        _check(price, boostBps, durationBlocks);
        id = _tiers.length;
        _tiers.push(Tier(price, boostBps, durationBlocks, true));
        emit TierSet(id, price, boostBps, durationBlocks, true);
    }

    function setTier(uint256 id, uint256 price, uint32 boostBps, uint64 durationBlocks, bool active) external onlyOwner {
        if (id >= _tiers.length) revert UnknownTier(id);
        _check(price, boostBps, durationBlocks);
        _tiers[id] = Tier(price, boostBps, durationBlocks, active);
        emit TierSet(id, price, boostBps, durationBlocks, active);
    }

    function _check(uint256 price, uint32 boostBps, uint64 durationBlocks) private view {
        if (price == 0 || boostBps <= 10_000 || boostBps > mining.maxBoostBps() || durationBlocks == 0 || durationBlocks > MAX_DURATION_BLOCKS) {
            revert BadTier();
        }
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        emit TreasuryChanged(treasury, newTreasury);
        treasury = newTreasury;
    }

    /// @notice The operator grants boosters paid outside the chain; zero means nobody can.
    function setOperator(address newOperator) external onlyOwner {
        emit OperatorChanged(operator, newOperator);
        operator = newOperator;
    }

    /// @notice Operator grants allowed per UTC day (0 stops grants).
    function setMaxGrantsPerDay(uint256 limit) external onlyOwner {
        if (limit > MAX_GRANTS_PER_DAY_LIMIT) revert BadLimit();
        emit MaxGrantsPerDayChanged(maxGrantsPerDay, limit);
        maxGrantsPerDay = limit;
    }

    /// @notice Step one of two: the new owner takes over only by calling acceptOwnership.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner(msg.sender);
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    function pause() external {
        if (msg.sender != owner && msg.sender != operator) revert NotOwner(msg.sender);
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }
}
