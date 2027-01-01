// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {OysBioGhaiShare} from "./OysBioGhaiShare.sol";

/// @dev What is used of OysBioRelease from 1.4.0 on.
interface ISeasonRelease {
    struct Position {
        address owner;
        uint8 kind;
        uint16 initialBps;
        uint16 parts;
        uint32 startDay;
        uint128 balance;
        uint128 granted;
        uint128 queued;
        uint128 earned;
        uint256 index;
    }

    function ghaiPool() external view returns (address);
    function loaded() external view returns (bool);
    function listingAt() external view returns (uint64);
    function day() external view returns (uint256);
    function positionsOf(address account) external view returns (uint256[] memory);
    function position(uint256 id) external view returns (Position memory);
    function payStaked(uint256 id, address account, uint256 amount) external returns (uint256);
    function payRewardStaked(uint256 id, address account, uint256 amount) external returns (uint256);
}

/// @title OysBio season airdrop
/// @notice An airdrop in seasons. Every season has a fixed amount and a fixed day after the listing; who gets how much is a list
/// that is published when the season is over.
///  - Season 0 is paid on the listing day in OYS that this contract holds. Every later season is paid as staked OYS out of an
///    allocation of the release contract: the coins earn at once and leave through the exit queue, after the buyers of the
///    sale. So a later season never puts more OYS on the market than the pool and the price reserve can take.
///  - A list (a Merkle root) is proposed by the admin, the 48-hour timelock, and stands in public for `review` seconds, on the
///    Mainnet at least 14 days, before anybody is paid. Until then the admin or the guardian can withdraw it; afterwards nobody
///    can change it.
///  - A quarter of every payment goes to the GHAI pool (OysBioGhaiShare; for staked payments the release contract does it).
///  - What nobody claimed within a year goes to `sweepTo`, fixed from the start; from a later season as staked OYS.
/// Amounts, days, admin, guardian, `sweepTo` and the GHAI pool can never be changed. The admin cannot take coins out: it can
/// only propose lists, and they stand in public before they count.
contract OysBioSeasonAirdrop is OysBioGhaiShare {
    struct Season {
        uint128 amount; // OYS of the season, the share of GHAI included
        uint32 startDay; // days after the listing
        uint64 finalAt; // from then on the list cannot be changed and is paid; 0 = no list
        bool closed;
        uint256 position; // in the release contract; not used by season 0
        bytes32 root;
        uint128 listed; // sum of the list
        uint128 claimed;
    }

    string public constant VERSION = "1.1.0";
    uint256 public constant CLAIM_TIME = 365 days;
    uint256 public constant MIN_REVIEW = 14 days;
    uint256 private constant MAINNET_CHAIN_ID = 69797;
    uint8 private constant KIND_OPEN = 1;
    uint8 private constant KIND_OTHER = 2;

    address public immutable admin;
    address public immutable guardian;
    address public immutable sweepTo;
    uint256 public immutable review;
    ISeasonRelease public release; // final once it has a listing time
    uint256 public totalClaimed;

    Season[] private _seasons;
    mapping(uint256 => mapping(address => bool)) public hasClaimed;

    event Connected(address release);
    event ListProposed(uint256 indexed season, bytes32 root, uint256 total, uint256 finalAt, string uri);
    event ListWithdrawn(uint256 indexed season, bytes32 root);
    event Claimed(uint256 indexed season, address indexed account, address indexed to, uint256 amount, bool staked);
    event Closed(uint256 indexed season, uint256 amount);

    error ZeroAddress();
    error BadConfig(string what);
    error NotAdmin(address caller);
    error NotGuardian(address caller);
    error NotConnected();
    error ListIsFinal();
    error NoList();
    error NotYet(uint256 from);
    error SeasonClosed();
    error AlreadyClaimed(address account);
    error OnlyItself(address account);
    error InvalidProof();
    error NotEnough(uint256 needed, uint256 available);
    error TransferFailed();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    constructor(uint128[] memory amounts, uint32[] memory startDays, uint256 review_, address admin_, address guardian_, address sweepTo_, address ghaiPool_)
        payable
        OysBioGhaiShare(ghaiPool_)
    {
        if (admin_ == address(0) || guardian_ == address(0) || sweepTo_ == address(0)) revert ZeroAddress();
        if (amounts.length == 0 || amounts.length != startDays.length || startDays[0] != 0) revert BadConfig("seasons");
        if (review_ == 0 || (block.chainid == MAINNET_CHAIN_ID && review_ < MIN_REVIEW)) revert BadConfig("review");
        for (uint256 i; i < amounts.length; ++i) {
            if (amounts[i] == 0 || (i != 0 && startDays[i] <= startDays[i - 1])) revert BadConfig("seasons");
            Season storage s = _seasons.push();
            (s.amount, s.startDay) = (amounts[i], startDays[i]);
        }
        (admin, guardian, sweepTo, review) = (admin_, guardian_, sweepTo_, review_);
    }

    /// @dev The coins of season 0. A node release that writes the balance needs no call.
    receive() external payable {}

    // ---- the lists ----

    /// @notice Names the release contract. It must hold exactly one allocation for every later season, in order, with the amount
    /// and the day of the season, and pay the same GHAI pool. While that contract has no listing time another one can still be
    /// named: nothing can be claimed before, and a contract that is never opened would keep this one shut for ever.
    /// Once it is open anybody can stake for this address (`stakeFor`), which adds one open position behind the allocations: it is
    /// passed over, so nobody can stop the connection with it.
    function connect(address release_) external onlyAdmin {
        if (address(release) != address(0) && release.listingAt() != 0) revert BadConfig("connected");
        ISeasonRelease r = ISeasonRelease(release_);
        if (r.ghaiPool() != ghaiPool || !r.loaded()) revert BadConfig("release");
        uint256[] memory ids = r.positionsOf(address(this));
        uint256 n = _seasons.length - 1;
        if (ids.length < n || (ids.length > n && r.position(ids[n]).kind != KIND_OPEN)) revert BadConfig("positions");
        for (uint256 i; i < n; ++i) {
            ISeasonRelease.Position memory p = r.position(ids[i]);
            Season storage s = _seasons[i + 1];
            if (p.kind != KIND_OTHER || p.initialBps != 10_000 || p.granted != s.amount || p.startDay != s.startDay) revert BadConfig("position");
            s.position = ids[i];
        }
        release = r;
        emit Connected(release_);
    }

    /// @notice Publishes the list of a season. A list that is not final yet is replaced and the review starts again.
    /// @param total Sum of the list, at most the amount of the season; no more than this is ever paid.
    /// @param uri Where the whole list can be read.
    function propose(uint256 season, bytes32 root, uint128 total, string calldata uri) external onlyAdmin {
        Season storage s = _seasons[season];
        if (s.closed) revert SeasonClosed();
        if (_final(s)) revert ListIsFinal();
        if (root == bytes32(0) || total == 0 || total > s.amount) revert BadConfig("list");
        uint64 finalAt = uint64(block.timestamp + review);
        (s.root, s.listed, s.finalAt) = (root, total, finalAt);
        emit ListProposed(season, root, total, finalAt, uri);
    }

    /// @notice Takes a list back during its review.
    function withdrawList(uint256 season) external {
        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian(msg.sender);
        Season storage s = _seasons[season];
        if (s.finalAt == 0) revert NoList();
        if (_final(s)) revert ListIsFinal();
        emit ListWithdrawn(season, s.root);
        (s.root, s.listed, s.finalAt) = (bytes32(0), 0, 0);
    }

    // ---- claims ----

    /// @notice Pays `account` its whole amount of a season. Anybody may call it; the coins always go to the account. Staked coins
    /// for a contract only when it calls itself: one that cannot leave the staking has to name another address (`claimTo`).
    function claim(uint256 season, address account, uint256 amount, bytes32[] calldata proof) external nonReentrant returns (uint256 paid) {
        if (season != 0 && msg.sender != account && account.code.length != 0) revert OnlyItself(account);
        return _claim(season, account, account, amount, proof);
    }

    /// @notice The same for the caller, paid to another address, for example when the caller is a contract that takes no OYS.
    function claimTo(uint256 season, address to, uint256 amount, bytes32[] calldata proof) external nonReentrant returns (uint256 paid) {
        if (to == address(0)) revert ZeroAddress();
        return _claim(season, msg.sender, to, amount, proof);
    }

    /// @notice Ends a season a year after its first claim day and sends the rest to `sweepTo`. Anybody may call it. Season 0 can be
    /// closed again, for coins that somebody sent here later.
    function close(uint256 season) external nonReentrant returns (uint256 amount) {
        Season storage s = _seasons[season];
        if (s.closed && season != 0) revert SeasonClosed();
        uint256 end = claimsFrom(season) + CLAIM_TIME;
        if (block.timestamp < end) revert NotYet(end);
        s.closed = true;
        amount = season == 0 ? available() : s.amount - s.claimed;
        emit Closed(season, amount);
        if (amount == 0) return 0;
        if (season == 0) _send(sweepTo, amount);
        else release.payStaked(s.position, sweepTo, amount);
    }

    // ---- views ----

    function seasonCount() external view returns (uint256) {
        return _seasons.length;
    }

    function seasonAt(uint256 season) external view returns (Season memory) {
        return _seasons[season];
    }

    /// @notice OYS here that do not belong to the GHAI pool.
    function available() public view returns (uint256) {
        return address(this).balance - ghaiOwed;
    }

    /// @notice First moment of the claims: the day of the season, or the end of the review if that is later. Without a list
    /// it is the day of the season. It fails while no listing time is fixed.
    function claimsFrom(uint256 season) public view returns (uint256 from) {
        Season storage s = _seasons[season];
        if (address(release) == address(0)) revert NotConnected();
        uint256 listing = release.listingAt();
        if (listing == 0) revert NotConnected();
        from = listing + s.startDay * release.day();
        if (s.finalAt > from) from = s.finalAt;
    }

    function verify(uint256 season, address account, uint256 amount, bytes32[] calldata proof) public view returns (bool) {
        bytes32 h = keccak256(bytes.concat(keccak256(abi.encode(account, amount))));
        for (uint256 i; i < proof.length; ++i) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        return h == _seasons[season].root;
    }

    // ---- internal ----

    function _final(Season storage s) private view returns (bool) {
        return s.finalAt != 0 && block.timestamp >= s.finalAt;
    }

    function _allRewards() internal view override returns (uint256) {
        return totalClaimed;
    }

    function _claim(uint256 season, address account, address to, uint256 amount, bytes32[] calldata proof) private returns (uint256 paid) {
        Season storage s = _seasons[season];
        if (s.closed) revert SeasonClosed();
        if (s.finalAt == 0) revert NoList();
        uint256 from = claimsFrom(season);
        if (block.timestamp < from) revert NotYet(from);
        if (hasClaimed[season][account]) revert AlreadyClaimed(account);
        if (!verify(season, account, amount, proof)) revert InvalidProof();
        uint256 left = s.listed - s.claimed;
        if (amount > left) revert NotEnough(amount, left);
        hasClaimed[season][account] = true;
        s.claimed += uint128(amount);
        emit Claimed(season, account, to, amount, season != 0);
        if (season != 0) {
            (paid,) = splitReward(amount);
            release.payRewardStaked(s.position, to, amount);
            return paid;
        }
        if (amount > available()) revert NotEnough(amount, available());
        totalClaimed += amount;
        paid = _takeShare(account, amount);
        _send(to, paid);
        _payGhai(ghaiOwed);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
