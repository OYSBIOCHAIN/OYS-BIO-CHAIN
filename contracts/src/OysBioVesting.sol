// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

contract OysBioVesting {
    address public beneficiary;
    uint256 public released;
    uint256[] private _releaseTimes;

    uint256 public constant MAX_RELEASES = 120;

    event Released(address indexed beneficiary, uint256 amount, uint256 totalReleased);

    error ZeroBeneficiary();
    error BadSchedule();
    error NothingToRelease();
    error TransferFailed();

    constructor(address beneficiary_, uint256[] memory releaseTimes_) payable {
        if (beneficiary_ == address(0)) revert ZeroBeneficiary();
        uint256 n = releaseTimes_.length;
        if (n == 0 || n > MAX_RELEASES) revert BadSchedule();
        for (uint256 i = 1; i < n; i++) {
            if (releaseTimes_[i] <= releaseTimes_[i - 1]) revert BadSchedule();
        }
        beneficiary = beneficiary_;
        _releaseTimes = releaseTimes_;
    }

    receive() external payable {}

    function releaseTimes() external view returns (uint256[] memory) {
        return _releaseTimes;
    }

    function releaseCount() external view returns (uint256) {
        return _releaseTimes.length;
    }

    function total() public view returns (uint256) {
        return address(this).balance + released;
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
        uint256 len = _releaseTimes.length;
        uint256 due = releasesDue(time);
        return due == len ? total() : (total() * due) / len;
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
}
