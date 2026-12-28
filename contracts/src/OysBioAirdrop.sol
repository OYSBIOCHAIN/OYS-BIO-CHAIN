// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {OysBioGhaiShare} from "./OysBioGhaiShare.sol";

/// @title OysBio airdrop
/// @notice Pays a fixed list of accounts on fixed dates. The list is a Merkle root over (account, amount), in the format of
/// OysBioClaim, and the dates are those of OysBioClaim as well; neither can ever be changed, and there is no admin.
///  - The amount in the list is the whole reward. A quarter of every payment goes to the GHAI pool (OysBioGhaiShare) and the
///    rest to the account: an entry of 1,000 OYS pays 750 to the account and 250 to GHAI. `claimable` gives both parts.
///  - Every account stands in the list once. With two entries the smaller one is lost, as in OysBioClaim; make the list with
///    contracts/scripts/claim-tree.mjs, which refuses that.
///  - Anybody may claim for a listed account; its part goes only to that account. The account itself can name another
///    address (`claimTo`).
///  - At least a year after the last date anybody can end the airdrop: what nobody claimed goes to `sweepTo`. What is owed to
///    the GHAI pool at that moment stays here for it.
/// The sales use OysBioClaim, which cuts nothing.
contract OysBioAirdrop is OysBioGhaiShare {
    string public constant VERSION = "1.0.0";
    uint256 public constant MAX_RELEASES = 120;
    uint256 public constant MAX_LAUNCH_PERCENT = 50;
    uint256 public constant MIN_SWEEP_DELAY = 365 days;

    bytes32 public immutable merkleRoot;
    uint256 public immutable startTime;
    uint256 public immutable launchPercent;
    uint256 public immutable sweepAfter;
    address public immutable sweepTo;
    /// @notice Whole amounts claimed: the part of the accounts and the part of GHAI.
    uint256 public totalClaimed;
    bool public swept;
    /// @notice Whole amount claimed for an account, the part of GHAI included.
    mapping(address => uint256) public claimed;
    uint256[] private _releaseTimes;

    event Funded(address indexed from, uint256 amount);
    /// @dev `amount` is the whole payment; RewardSplit, in the same transaction, has both parts.
    event Claimed(address indexed account, address indexed to, uint256 amount, uint256 totalForAccount);
    event Swept(address indexed to, uint256 amount);

    error ZeroRoot();
    error ZeroAddress();
    error BadSchedule();
    error InvalidProof();
    error NothingToClaim();
    error NotEnoughFunds(uint256 needed, uint256 available);
    error ClaimEnded();
    error TooEarly();
    error TransferFailed();

    constructor(bytes32 root, uint256 start, uint256 launchPercent_, uint256[] memory releaseTimes_, uint256 sweepAfter_, address sweepTo_, address ghaiPool_)
        payable
        OysBioGhaiShare(ghaiPool_)
    {
        if (root == bytes32(0)) revert ZeroRoot();
        if (sweepTo_ == address(0)) revert ZeroAddress();
        uint256 n = releaseTimes_.length;
        if (n == 0 || n > MAX_RELEASES || launchPercent_ > MAX_LAUNCH_PERCENT || releaseTimes_[0] < start) revert BadSchedule();
        for (uint256 i = 1; i < n; ++i) if (releaseTimes_[i] <= releaseTimes_[i - 1]) revert BadSchedule();
        if (sweepAfter_ < releaseTimes_[n - 1] + MIN_SWEEP_DELAY) revert BadSchedule();
        merkleRoot = root;
        startTime = start;
        launchPercent = launchPercent_;
        sweepAfter = sweepAfter_;
        sweepTo = sweepTo_;
        _releaseTimes = releaseTimes_;
        if (msg.value != 0) emit Funded(msg.sender, msg.value);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    // ---- views ----

    function releaseTimes() external view returns (uint256[] memory) {
        return _releaseTimes;
    }

    /// @notice OYS for the accounts: the balance without what is already owed to the GHAI pool.
    function available() public view returns (uint256) {
        return address(this).balance - ghaiOwed;
    }

    /// @notice The part of `amount` that is due at `time`, before the split.
    function vestedOf(uint256 amount, uint256 time) public view returns (uint256) {
        if (time < startTime) return 0;
        uint256 n = _releaseTimes.length;
        uint256 due;
        while (due < n && _releaseTimes[due] <= time) ++due;
        if (due == n) return amount;
        uint256 first = (amount * launchPercent) / 100;
        return first + ((amount - first) * due) / n;
    }

    function verify(address account, uint256 amount, bytes32[] calldata proof) public view returns (bool) {
        bytes32 h = keccak256(bytes.concat(keccak256(abi.encode(account, amount))));
        for (uint256 i; i < proof.length; ++i) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        return h == merkleRoot;
    }

    /// @notice What a claim would pay now: the whole amount, the part of the account and the part of GHAI.
    function claimable(address account, uint256 amount, bytes32[] calldata proof) external view returns (uint256 reward, uint256 toAccount, uint256 toGhai) {
        if (!swept && verify(account, amount, proof)) reward = vestedOf(amount, block.timestamp) - claimed[account];
        (toAccount, toGhai) = splitReward(reward);
    }

    // ---- claiming ----

    /// @notice Pays a listed account what is due. Returns what the account received.
    function claim(address account, uint256 amount, bytes32[] calldata proof) external nonReentrant returns (uint256 paid) {
        return _claim(account, account, amount, proof);
    }

    /// @notice The listed account sends its part to another address, for a wallet that cannot receive OYS.
    function claimTo(address to, uint256 amount, bytes32[] calldata proof) external nonReentrant returns (uint256 paid) {
        if (to == address(0)) revert ZeroAddress();
        return _claim(msg.sender, to, amount, proof);
    }

    /// @notice Ends the airdrop once `sweepAfter` has passed; the rest goes to `sweepTo`.
    function sweep() external nonReentrant returns (uint256 amount) {
        if (block.timestamp < sweepAfter) revert TooEarly();
        swept = true;
        amount = available();
        emit Swept(sweepTo, amount);
        _send(sweepTo, amount);
    }

    // ---- internal ----

    function _allRewards() internal view override returns (uint256) {
        return totalClaimed;
    }

    function _claim(address account, address to, uint256 amount, bytes32[] calldata proof) private returns (uint256 paid) {
        if (swept) revert ClaimEnded();
        if (!verify(account, amount, proof)) revert InvalidProof();
        uint256 reward = vestedOf(amount, block.timestamp) - claimed[account];
        if (reward == 0) revert NothingToClaim();
        if (reward > available()) revert NotEnoughFunds(reward, available());
        claimed[account] += reward;
        totalClaimed += reward;
        emit Claimed(account, to, reward, claimed[account]);
        paid = _takeShare(account, reward);
        _send(to, paid);
        _payGhai(ghaiOwed);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
