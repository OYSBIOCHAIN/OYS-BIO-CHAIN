// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio grant vesting (revocable by the grantor)
/// @notice Holds OYS for one beneficiary and pays it out in equal parts on fixed dates, like OysBioVesting.
///         Anyone may call `release`, which always pays the beneficiary what is due.
///         The grantor may end the grant once with `revoke`: what is due by then stays claimable by the
///         beneficiary, what is not yet due goes back to the grantor. The grantor cannot take what is already
///         due, change the dates, or change the beneficiary alone.
///         The beneficiary may move the grant to a new address; the grantor confirms that exact address.
/// @dev Fund it by sending OYS to it (or with the deployment). Coins sent before `revoke` join the grant and
///      follow the same dates. After `revoke` plain transfers are refused; OYS forced in anyway (SELFDESTRUCT,
///      block reward) can be returned to the grantor with `recoverExcess`.
contract OysBioGrantVesting {
    address public immutable grantor;
    address public beneficiary;
    address public pendingBeneficiary;
    uint256 public released;
    bool public revoked;
    uint256 public revokedTotal;
    uint256[] private _releaseTimes;

    uint256 public constant MAX_RELEASES = 120;

    event Released(address indexed beneficiary, uint256 amount, uint256 totalReleased);
    event Revoked(uint256 keptForBeneficiary, uint256 returnedToGrantor);
    event BeneficiaryProposed(address indexed current, address indexed proposed);
    event BeneficiaryChanged(address indexed previous, address indexed current);
    event ExcessRecovered(uint256 amount);

    error ZeroAddress();
    error BadSchedule();
    error NothingToRelease();
    error TransferFailed();
    error NotGrantor();
    error NotBeneficiary();
    error AlreadyRevoked();
    error NotRevoked();
    error WrongPendingBeneficiary();
    error NothingToRecover();

    constructor(address grantor_, address beneficiary_, uint256[] memory releaseTimes_) payable {
        if (grantor_ == address(0) || beneficiary_ == address(0)) revert ZeroAddress();
        uint256 n = releaseTimes_.length;
        if (n == 0 || n > MAX_RELEASES) revert BadSchedule();
        for (uint256 i = 1; i < n; i++) {
            if (releaseTimes_[i] <= releaseTimes_[i - 1]) revert BadSchedule();
        }
        grantor = grantor_;
        beneficiary = beneficiary_;
        _releaseTimes = releaseTimes_;
    }

    receive() external payable {
        if (revoked) revert AlreadyRevoked();
    }

    function releaseTimes() external view returns (uint256[] memory) {
        return _releaseTimes;
    }

    function releaseCount() external view returns (uint256) {
        return _releaseTimes.length;
    }

    /// @notice Everything the beneficiary gets in the end: the whole grant, or after `revoke` what was due then.
    function total() public view returns (uint256) {
        return revoked ? revokedTotal : address(this).balance + released;
    }

    function releasesDue(uint256 time) public view returns (uint256) {
        uint256 lo = 0;
        uint256 hi = _releaseTimes.length;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (_releaseTimes[mid] <= time) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    function vestedAmount(uint256 time) public view returns (uint256) {
        if (revoked) return revokedTotal;
        uint256 len = _releaseTimes.length;
        uint256 due = releasesDue(time);
        uint256 all = address(this).balance + released;
        return due == len ? all : (all * due) / len;
    }

    function releasable() public view returns (uint256) {
        return vestedAmount(block.timestamp) - released;
    }

    function release() external returns (uint256 amount) {
        amount = releasable();
        if (amount == 0) revert NothingToRelease();
        released += amount;
        address to = beneficiary;
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Released(to, amount, released);
    }

    /// @notice Ends the grant: what is due now stays claimable by the beneficiary, the rest goes to the grantor.
    function revoke() external returns (uint256 returned) {
        if (msg.sender != grantor) revert NotGrantor();
        if (revoked) revert AlreadyRevoked();
        uint256 kept = vestedAmount(block.timestamp);
        returned = address(this).balance + released - kept;
        revoked = true;
        revokedTotal = kept;
        emit Revoked(kept, returned);
        if (returned != 0) {
            (bool ok, ) = grantor.call{value: returned}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @notice After `revoke`: sends OYS that arrived anyway (beyond what the beneficiary can still claim) to the grantor.
    function recoverExcess() external returns (uint256 amount) {
        if (!revoked) revert NotRevoked();
        amount = address(this).balance - (revokedTotal - released);
        if (amount == 0) revert NothingToRecover();
        (bool ok, ) = grantor.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit ExcessRecovered(amount);
    }

    /// @notice The beneficiary names a new address (address(0) cancels); it takes effect when the grantor confirms it.
    function proposeBeneficiary(address next) external {
        if (msg.sender != beneficiary) revert NotBeneficiary();
        pendingBeneficiary = next;
        emit BeneficiaryProposed(msg.sender, next);
    }

    function confirmBeneficiary(address next) external {
        if (msg.sender != grantor) revert NotGrantor();
        if (next == address(0) || next != pendingBeneficiary) revert WrongPendingBeneficiary();
        address previous = beneficiary;
        beneficiary = next;
        pendingBeneficiary = address(0);
        emit BeneficiaryChanged(previous, next);
    }
}
