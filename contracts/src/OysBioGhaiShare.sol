// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

/// @dev Only the GHAI pool (OysBioHealthPool from 2.0.0 on) has this question; 0 means "not a source yet".
interface IGhaiPool {
    function kindOf(address source) external view returns (uint8);
}

/// @title OysBio GHAI share
/// @notice The one place where a reward is split: a quarter goes to the GHAI pool, the rest to the person who earned it.
/// Mining, validator staking, Stake & earn, the airdrop and the staking rewards of the release contract all use this code.
///  - The share is fixed at 25%, for everybody. Nobody can change it, and nobody is left out.
///  - It is taken from a reward at the moment that reward is paid. Rates, allocations and daily limits stay as they are:
///    they count the whole reward. Coins that somebody staked, bought or locked are not a reward and are never split.
///  - The share is rounded down to the wei and the person gets the rest, so both parts always add up to the reward. A
///    payment so small that rounding matters (under 4 wei) costs far more in gas than it saves.
///  - The pool is a contract, fixed when the paying contract is made. If it does not take the coins, for any reason, they
///    stay here as `ghaiOwed`, kept apart from the reward pool, and the person is paid all the same. Anybody can send them
///    on later with `pushGhai`.
abstract contract OysBioGhaiShare is ReentrancyGuard {
    /// @notice The share of every reward that goes to the GHAI pool, in basis points.
    uint256 public constant GHAI_SHARE_BPS = 2_500;
    /// @dev Gas for the pool to take the coins; the pool needs less than 25,000 the first time and less than 10,000 later.
    uint256 private constant POOL_GAS = 60_000;
    /// @dev What must be left so that the pool really gets POOL_GAS: 64/63 of it, the price of the call, and before that the
    /// booking, which writes `ghaiPaid` for the first time at the first payment.
    uint256 private constant POOL_NEEDS = 100_000;

    address public immutable ghaiPool;
    /// @notice Sent to the GHAI pool so far.
    uint256 public ghaiPaid;
    /// @notice Taken from rewards and not sent yet. These coins belong to the GHAI pool: nothing else can use them.
    uint256 public ghaiOwed;

    event RewardSplit(address indexed account, uint256 reward, uint256 toAccount, uint256 toGhai);
    event GhaiPaid(uint256 amount);
    event GhaiNotTaken(uint256 owed);

    error GhaiPoolNotAContract(address pool);
    error GhaiPoolRefused(uint256 amount);
    error MoreGasNeeded();

    constructor(address ghaiPool_) {
        if (ghaiPool_.code.length == 0) revert GhaiPoolNotAContract(ghaiPool_);
        // The address can never be changed, so a mistake has to fail here: an old pool, a token, a multisig or any other contract
        // does not know this question. It does not keep out a contract that was made to look like the pool.
        if (IGhaiPool(ghaiPool_).kindOf(address(this)) != 0) revert GhaiPoolNotAContract(ghaiPool_);
        ghaiPool = ghaiPool_;
    }

    /// @notice How a reward is split. It works for a yearly rate as well: 1200 (12%) gives 900 and 300.
    function splitReward(uint256 reward) public pure returns (uint256 toAccount, uint256 toGhai) {
        toGhai = (reward * GHAI_SHARE_BPS) / 10_000;
        toAccount = reward - toGhai;
    }

    /// @notice All rewards so far, the part of the people who earned them, the part of GHAI, and how much of that part was
    /// sent to the pool and how much still waits here.
    function rewardTotals() external view returns (uint256 rewards, uint256 toAccounts, uint256 toGhai, uint256 sent, uint256 waiting) {
        rewards = _allRewards();
        (sent, waiting) = (ghaiPaid, ghaiOwed);
        toGhai = sent + waiting;
        toAccounts = rewards - toGhai;
    }

    /// @notice Sends what is owed to the GHAI pool. Anybody may call it.
    function pushGhai() external virtual nonReentrant returns (uint256 sent) {
        uint256 amount = ghaiOwed;
        sent = _payGhai(amount);
        if (sent != amount) revert GhaiPoolRefused(amount);
    }

    /// @dev All rewards paid so far, the share included.
    function _allRewards() internal view virtual returns (uint256);

    /// @dev Books the share of a reward that is being paid and returns the part of the account.
    function _takeShare(address account, uint256 reward) internal returns (uint256 toAccount) {
        uint256 toGhai;
        (toAccount, toGhai) = splitReward(reward);
        ghaiOwed += toGhai;
        emit RewardSplit(account, reward, toAccount, toGhai);
    }

    /// @dev Tries to send `amount` of what is owed; returns 0 if the pool did not take it. It never fails because of the pool:
    /// the pool gets a fixed amount of gas and its answer is not copied. Too little gas from the caller is refused, because
    /// otherwise a wallet would find that the payment also works without the share and always leave the share behind.
    function _payGhai(uint256 amount) internal returns (uint256 sent) {
        if (amount == 0) return 0;
        if (gasleft() < POOL_NEEDS) revert MoreGasNeeded();
        ghaiOwed -= amount;
        ghaiPaid += amount;
        address pool = ghaiPool;
        bool ok;
        assembly ("memory-safe") {
            ok := call(POOL_GAS, pool, amount, 0, 0, 0, 0)
        }
        if (ok) {
            emit GhaiPaid(amount);
            return amount;
        }
        ghaiPaid -= amount;
        ghaiOwed += amount;
        emit GhaiNotTaken(ghaiOwed);
    }
}
