// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {VestingWallet} from "oz54/finance/VestingWallet.sol";
import {VestingWalletCliff} from "oz54/finance/VestingWalletCliff.sol";

/// @title OysBio Studio token lock
/// @notice Locks OYS (sent with the deployment or later) and any ERC-20 sent to it for a beneficiary,
///         made with OysBio Studio (app.oys.bio/create). Nothing is released before `start + cliff`; after
///         that the vested part grows linearly until `start + duration`. With `duration == 0` everything
///         unlocks at once at `start`. Anyone may call `release`, which always pays the beneficiary.
/// @dev OpenZeppelin VestingWallet + VestingWalletCliff. The beneficiary is the owner and may hand the lock
///      to another address with `transferOwnership`. Nobody can take funds back early. `renounceOwnership` is
///      turned off: with no owner, `release` (open to anyone) would pay the vested OYS to address(0) and burn
///      it, and leave vested tokens stuck for ever (continuous audit 22 December 2026, SC2). Locks made with
///      the earlier template (contracts/deployed/OysBioStudioVesting-1.0.0.sol) still have it.
contract OysBioStudioVesting is VestingWalletCliff {
    error RenounceDisabled();

    constructor(address beneficiary, uint64 startTimestamp, uint64 durationSeconds, uint64 cliffSeconds)
        payable
        VestingWallet(beneficiary, startTimestamp, durationSeconds)
        VestingWalletCliff(cliffSeconds)
    {}

    /// @notice Always reverts: a lock must keep a beneficiary. Use `transferOwnership` to hand it over.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
