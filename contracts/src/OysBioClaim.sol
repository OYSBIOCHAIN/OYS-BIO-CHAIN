// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

contract OysBioClaim {
    bytes32 public merkleRoot;
    uint256 public startTime;
    uint256 public launchPercent;
    uint256 public sweepAfter;
    address public sweepTo;
    uint256 public totalClaimed;
    bool public swept;
    mapping(address => uint256) public claimed;
    uint256[] private _releaseTimes;

    uint256 public constant MAX_RELEASES = 120;
    uint256 public constant MAX_LAUNCH_PERCENT = 50;
    uint256 public constant MIN_SWEEP_DELAY = 365 days;

    event Claimed(address indexed account, uint256 amount, uint256 totalForAccount);
    event Swept(address indexed to, uint256 amount);
    event ClaimedTo(address indexed account, address indexed to, uint256 amount);

    error ZeroRoot();
    error ZeroSweepTo();
    error BadSchedule();
    error InvalidProof();
    error NothingToClaim();
    error ClaimEnded();
    error TooEarly();
    error TransferFailed();
    error ZeroRecipient();

    constructor(bytes32 root, uint256 start, uint256 launchPct, uint256[] memory releaseTimes_, uint256 sweepAfter_, address sweepTo_) payable {
        if (root == bytes32(0)) revert ZeroRoot();
        if (sweepTo_ == address(0)) revert ZeroSweepTo();
        uint256 n = releaseTimes_.length;
        if (n == 0 || n > MAX_RELEASES || launchPct > MAX_LAUNCH_PERCENT || releaseTimes_[0] < start) revert BadSchedule();
        for (uint256 i = 1; i < n; i++) {
            if (releaseTimes_[i] <= releaseTimes_[i - 1]) revert BadSchedule();
        }
        if (sweepAfter_ < releaseTimes_[n - 1] + MIN_SWEEP_DELAY) revert BadSchedule();
        merkleRoot = root;
        startTime = start;
        launchPercent = launchPct;
        sweepAfter = sweepAfter_;
        sweepTo = sweepTo_;
        _releaseTimes = releaseTimes_;
    }

    receive() external payable {}

    function releaseTimes() external view returns (uint256[] memory) {
        return _releaseTimes;
    }

    function releaseCount() external view returns (uint256) {
        return _releaseTimes.length;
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

    function vestedOf(uint256 amount, uint256 time) public view returns (uint256) {
        if (time < startTime) return 0;
        uint256 len = _releaseTimes.length;
        uint256 due = releasesDue(time);
        if (due == len) return amount;
        uint256 atLaunch = (amount * launchPercent) / 100;
        return atLaunch + ((amount - atLaunch) * due) / len;
    }

    function verify(address account, uint256 amount, bytes32[] calldata proof) public view returns (bool) {
        bytes32 h = keccak256(bytes.concat(keccak256(abi.encode(account, amount))));
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        return h == merkleRoot;
    }

    function claimable(address account, uint256 amount, bytes32[] calldata proof) external view returns (uint256) {
        if (swept || !verify(account, amount, proof)) return 0;
        return vestedOf(amount, block.timestamp) - claimed[account];
    }

    // anyone may claim for a listed account; the coins go only to that account
    function claim(address account, uint256 amount, bytes32[] calldata proof) external returns (uint256 sent) {
        sent = _claim(account, account, amount, proof);
    }

    // the listed account itself sends its coins to another address, for a wallet that cannot receive OYS (OYS-273)
    function claimTo(address to, uint256 amount, bytes32[] calldata proof) external returns (uint256 sent) {
        if (to == address(0)) revert ZeroRecipient();
        sent = _claim(msg.sender, to, amount, proof);
        emit ClaimedTo(msg.sender, to, sent);
    }

    function _claim(address account, address to, uint256 amount, bytes32[] calldata proof) private returns (uint256 sent) {
        if (swept) revert ClaimEnded();
        if (!verify(account, amount, proof)) revert InvalidProof();
        sent = vestedOf(amount, block.timestamp) - claimed[account];
        if (sent == 0) revert NothingToClaim();
        uint256 total = claimed[account] + sent;
        claimed[account] = total;
        totalClaimed += sent;
        (bool ok, ) = to.call{value: sent}("");
        if (!ok) revert TransferFailed();
        emit Claimed(account, sent, total);
    }

    function sweep() external returns (uint256 amount) {
        if (block.timestamp < sweepAfter) revert TooEarly();
        swept = true;
        amount = address(this).balance;
        address to = sweepTo;
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Swept(to, amount);
    }
}
