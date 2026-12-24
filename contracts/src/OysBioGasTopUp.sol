// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio gas top-up
/// @notice Keeps hot relayer accounts (for example the mining relayer) supplied with a small amount of gas money, so the
///         hot account never needs to hold more than one top-up and the large balance stays with the treasury
///         (audit OYS-112). The treasury (a timelock or Safe) funds this contract; anyone may call `topUp` for an
///         allowlisted relayer whose balance fell below `minBalance`, and the relayer is filled up to `targetBalance`.
///         A stolen relayer key can therefore take at most `dailyCap` per UTC day out of this contract, and at most
///         one top-up per relayer per `cooldown`. The owner (the treasury timelock) sets the list and the limits and
///         can take the money back; the guardian can only stop top-ups and remove relayers, never add or withdraw.
contract OysBioGasTopUp {
    string public constant VERSION = "1.0.0";

    address public owner;
    address public pendingOwner;
    address public guardian;
    bool public paused;

    uint128 public minBalance; // a relayer below this may be topped up
    uint128 public targetBalance; // ... up to this balance
    uint128 public dailyCap; // most wei this contract sends per UTC day, all relayers together
    uint64 public cooldown; // seconds between two top-ups of the same relayer

    uint64 public currentDay; // block.timestamp / 1 days of the last top-up
    uint128 public spentToday; // wei sent on currentDay

    mapping(address => bool) public isRelayer;
    mapping(address => uint256) public lastTopUp;

    bool private busy;

    event Funded(address indexed from, uint256 amount);
    event ToppedUp(address indexed relayer, address indexed caller, uint256 amount, uint256 newBalance);
    event RelayerSet(address indexed relayer, bool allowed);
    event LimitsSet(uint128 minBalance, uint128 targetBalance, uint128 dailyCap, uint64 cooldown);
    event Paused(address indexed by, bool paused);
    event GuardianSet(address indexed guardian);
    event Withdrawn(address indexed to, uint256 amount);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error ZeroAddress();
    error NotOwner();
    error NotGuardian();
    error NotPendingOwner();
    error BadLimits();
    error IsPaused();
    error NotRelayer();
    error NotLow();
    error TooSoon();
    error DailyCapReached();
    error Empty();
    error Busy();
    error SendFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyGuardianOrOwner() {
        if (msg.sender != guardian && msg.sender != owner) revert NotGuardian();
        _;
    }

    constructor(
        address owner_,
        address guardian_,
        address[] memory relayers,
        uint128 minBalance_,
        uint128 targetBalance_,
        uint128 dailyCap_,
        uint64 cooldown_
    ) {
        if (owner_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        owner = owner_;
        guardian = guardian_;
        emit OwnershipTransferred(address(0), owner_);
        emit GuardianSet(guardian_);
        _setLimits(minBalance_, targetBalance_, dailyCap_, cooldown_);
        for (uint256 i = 0; i < relayers.length; i++) {
            _setRelayer(relayers[i], true);
        }
    }

    /// @notice Funding: the treasury sends coins here.
    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @notice What `topUp(relayer)` would send right now (0 when it would revert).
    function needs(address relayer) public view returns (uint256) {
        if (paused || busy || !isRelayer[relayer]) return 0;
        uint256 last = lastTopUp[relayer];
        if (last != 0 && block.timestamp < last + cooldown) return 0;
        uint256 bal = relayer.balance;
        if (bal >= minBalance) return 0;
        uint256 amount = targetBalance - bal;
        uint256 spent = _spentOn(block.timestamp / 1 days);
        uint256 left = spent >= dailyCap ? 0 : dailyCap - spent; // the owner may lower the cap below what was sent today
        if (amount > left) amount = left;
        if (amount > address(this).balance) amount = address(this).balance;
        return amount;
    }

    /// @notice Fills `relayer` up to `targetBalance` when it fell below `minBalance`. Anyone may call this.
    function topUp(address relayer) public returns (uint256 amount) {
        if (busy) revert Busy();
        if (paused) revert IsPaused();
        if (!isRelayer[relayer]) revert NotRelayer();
        uint256 last = lastTopUp[relayer];
        if (last != 0 && block.timestamp < last + cooldown) revert TooSoon();
        uint256 bal = relayer.balance;
        if (bal >= minBalance) revert NotLow();
        amount = targetBalance - bal;
        uint64 today = uint64(block.timestamp / 1 days);
        uint256 spent = _spentOn(today);
        uint256 left = spent >= dailyCap ? 0 : dailyCap - spent;
        if (left == 0) revert DailyCapReached();
        if (amount > left) amount = left;
        if (amount > address(this).balance) amount = address(this).balance;
        if (amount == 0) revert Empty();
        // effects before the call; the lock also stops a relayer contract from calling back in
        busy = true;
        currentDay = today;
        // forge-lint: disable-next-line(unsafe-typecast)
        spentToday = uint128(spent + amount); // spent + amount <= dailyCap, which is a uint128
        lastTopUp[relayer] = block.timestamp;
        (bool ok,) = payable(relayer).call{value: amount}("");
        if (!ok) revert SendFailed();
        busy = false;
        emit ToppedUp(relayer, msg.sender, amount, relayer.balance);
    }

    /// @notice Tops up every listed relayer that needs it; relayers that do not need it are skipped.
    function topUpMany(address[] calldata relayers) external returns (uint256 total) {
        for (uint256 i = 0; i < relayers.length; i++) {
            if (needs(relayers[i]) != 0) total += topUp(relayers[i]);
        }
    }

    // ------------------------------------------------------------------ owner (treasury timelock)

    function setRelayer(address relayer, bool allowed) external onlyOwner {
        _setRelayer(relayer, allowed);
    }

    function setLimits(uint128 minBalance_, uint128 targetBalance_, uint128 dailyCap_, uint64 cooldown_) external onlyOwner {
        _setLimits(minBalance_, targetBalance_, dailyCap_, cooldown_);
    }

    function setGuardian(address guardian_) external onlyOwner {
        if (guardian_ == address(0)) revert ZeroAddress();
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Paused(msg.sender, false);
    }

    /// @notice Takes coins back to `to` (for example the treasury).
    function withdraw(address payable to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (busy) revert Busy();
        busy = true;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
        busy = false;
        emit Withdrawn(to, amount);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ------------------------------------------------------------------ guardian (fast brake, owner too)

    function pause() external onlyGuardianOrOwner {
        paused = true;
        emit Paused(msg.sender, true);
    }

    /// @notice A relayer key is suspected stolen: stop its top-ups at once (adding back needs the owner).
    function removeRelayer(address relayer) external onlyGuardianOrOwner {
        _setRelayer(relayer, false);
    }

    // ------------------------------------------------------------------ internal

    function _spentOn(uint256 day) internal view returns (uint256) {
        return day == currentDay ? spentToday : 0;
    }

    function _setRelayer(address relayer, bool allowed) internal {
        if (relayer == address(0)) revert ZeroAddress();
        isRelayer[relayer] = allowed;
        emit RelayerSet(relayer, allowed);
    }

    function _setLimits(uint128 minBalance_, uint128 targetBalance_, uint128 dailyCap_, uint64 cooldown_) internal {
        if (minBalance_ == 0 || targetBalance_ < minBalance_ || dailyCap_ == 0) revert BadLimits();
        minBalance = minBalance_;
        targetBalance = targetBalance_;
        dailyCap = dailyCap_;
        cooldown = cooldown_;
        emit LimitsSet(minBalance_, targetBalance_, dailyCap_, cooldown_);
    }
}
