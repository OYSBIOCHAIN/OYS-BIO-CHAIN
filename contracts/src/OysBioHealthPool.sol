// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

/// @dev Every contract that pays rewards names the pool it sends the share to (OysBioGhaiShare).
interface IPaysGhai {
    function ghaiPool() external view returns (address);
    function ghaiPaid() external view returns (uint256);
}

/// @title OysBio GHAI pool
/// @notice Holds the coins of GHAI, the health programme of OysBio: a quarter of every reward paid by mining, validator
///         staking, Stake & earn, the staking of the sale buyers and the airdrop. The contracts that pay those rewards take
///         the quarter from the reward and send it here in coins. There is no other wallet: what this contract holds is all
///         there is, and nothing is only promised.
///
///         Money in. Every coin counts, also a gift of anybody and a coin that arrives without a call. `receivedFrom` keeps
///         how much came from which address, from the first coin on. The admin gives the paying contracts their kind, so the
///         sums per kind can be shown; it works backwards as well, and it moves no coin. What did not come from such a
///         contract as the share of a reward is a gift (`shareFrom`).
///
///         Money out. Only the admin (a 48-hour timelock behind a multisig on the Mainnet) pays out, each time with a
///         recipient, an amount, the hash of the document that explains it and a short public label. All of it stays readable
///         in `payouts`. The contract cannot know who the recipient is: the 48 hours in public and the published document are
///         the check. Never put anything about a patient into the label or into a document whose hash is used here. The
///         guardian can stop payouts at once and can do nothing else; only the admin opens them again.
///
///         collected = paid out + balance, to the wei and at any moment. There is no upgrade and no way back for coins, also
///         not to a paying contract that is named here: they leave only as a payout with a document and a label. Coins that were
///         paid out and are sent here again count as collected again; `payouts` shows it.
contract OysBioHealthPool is ReentrancyGuard {
    string public constant VERSION = "2.0.0";
    uint256 public constant MAX_LABEL = 64;
    uint256 public constant MAX_SOURCES = 64;

    enum Kind {
        Gift, // everything that did not come from a contract below
        Mining,
        ValidatorStaking,
        StakeAndEarn,
        SaleBuyers, // the staking rewards of the release contract
        Airdrop
    }

    struct Payout {
        address to;
        uint64 time;
        uint256 amount;
        bytes32 ref; // hash of the published document
        string label;
    }

    address public admin;
    address public pendingAdmin;
    address public guardian;
    bool public payoutsPaused;
    uint256 public paidOut;

    mapping(address from => uint256) public receivedFrom;
    mapping(address source => Kind) public kindOf;
    mapping(bytes32 ref => bool) public refUsed;
    address[] private _sources;
    Payout[] private _payouts;

    event Received(address indexed from, uint256 amount);
    event SourceSet(address indexed source, Kind kind);
    event PaidOut(uint256 indexed id, address indexed to, bytes32 indexed ref, uint256 amount, string label);
    event PayoutsPaused(address indexed by);
    event PayoutsUnpaused(address indexed by);
    event GuardianChanged(address indexed previous, address indexed current);
    event AdminProposed(address indexed proposed);
    event AdminChanged(address indexed previous, address indexed current);

    error ZeroAddress();
    error ZeroAmount();
    error NotAdmin();
    error NotGuardian();
    error NotASource(address source);
    error TooManySources();
    error PayoutsArePaused();
    error NotEnough(uint256 asked, uint256 available);
    error BadRecipient();
    error BadReference();
    error BadLabel();
    error TransferFailed();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    constructor(address admin_, address guardian_) {
        if (admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        admin = admin_;
        guardian = guardian_;
        emit AdminChanged(address(0), admin_);
        emit GuardianChanged(address(0), guardian_);
    }

    // ---- money in: open to everyone ----

    /// @dev Must stay cheap: the paying contracts give it 60,000 gas (OysBioGhaiShare). It cannot fail.
    receive() external payable {
        receivedFrom[msg.sender] += msg.value;
        emit Received(msg.sender, msg.value);
    }

    // ---- views ----

    /// @notice Everything that ever came in: what is here and what was paid out.
    function collected() public view returns (uint256) {
        return address(this).balance + paidOut;
    }

    /// @notice All figures at once: collected in total, collected per kind (in the order of `Kind`: gifts, mining, validator
    ///         staking, Stake & earn, buyers of the sales, airdrop), paid out in total, and the balance now.
    function overview() external view returns (uint256 total, uint256[6] memory byKind, uint256 paid, uint256 balance) {
        balance = address(this).balance;
        paid = paidOut;
        total = balance + paid;
        uint256 gifts = total;
        uint256 n = _sources.length;
        for (uint256 i; i < n; ++i) {
            address s = _sources[i];
            uint256 amount = shareFrom(s);
            byKind[uint256(kindOf[s])] += amount;
            gifts -= amount;
        }
        byKind[uint256(Kind.Gift)] = gifts;
    }

    /// @notice Every paying contract with its kind and what came from it.
    function sources() external view returns (address[] memory list, Kind[] memory kinds, uint256[] memory amounts) {
        list = _sources;
        kinds = new Kind[](list.length);
        amounts = new uint256[](list.length);
        for (uint256 i; i < list.length; ++i) (kinds[i], amounts[i]) = (kindOf[list[i]], shareFrom(list[i]));
    }

    /// @notice What came from a paying contract as the share of rewards. Anything more that it sent (a miner who names this pool
    ///         as the receiver, an admin who sends the rest of a reward pool here) is a gift.
    function shareFrom(address source) public view returns (uint256 amount) {
        amount = receivedFrom[source];
        uint256 share = IPaysGhai(source).ghaiPaid();
        if (share < amount) amount = share;
    }

    function payoutCount() external view returns (uint256) {
        return _payouts.length;
    }

    /// @notice The payouts from number `from` (the first is 0), at most `max`, oldest first.
    function payouts(uint256 from, uint256 max) external view returns (Payout[] memory list) {
        uint256 n = _payouts.length;
        if (from >= n) return list;
        n -= from;
        if (n > max) n = max;
        list = new Payout[](n);
        for (uint256 i; i < n; ++i) list[i] = _payouts[from + i];
    }

    // ---- admin (the timelock) and guardian ----

    /// @notice Gives a paying contract its kind, or corrects it. The contract itself has to name this pool as the receiver of
    ///         its share. It can not become a gift again.
    function setSource(address source, Kind kind) external onlyAdmin {
        if (kind == Kind.Gift || source.code.length == 0 || IPaysGhai(source).ghaiPool() != address(this)) revert NotASource(source);
        IPaysGhai(source).ghaiPaid(); // has to answer: `overview` asks for it
        if (kindOf[source] == Kind.Gift) {
            if (_sources.length == MAX_SOURCES) revert TooManySources();
            _sources.push(source);
        }
        kindOf[source] = kind;
        emit SourceSet(source, kind);
    }

    /// @notice Pays `amount` to a health programme. `ref` is the hash of the published document behind it, used once only.
    function payout(address payable to, uint256 amount, bytes32 ref, string calldata label) external onlyAdmin nonReentrant {
        if (payoutsPaused) revert PayoutsArePaused();
        if (to == address(0) || to == address(this) || kindOf[to] != Kind.Gift) revert BadRecipient();
        if (amount == 0) revert ZeroAmount();
        if (amount > address(this).balance) revert NotEnough(amount, address(this).balance);
        if (ref == 0 || refUsed[ref]) revert BadReference();
        if (bytes(label).length == 0 || bytes(label).length > MAX_LABEL) revert BadLabel();
        refUsed[ref] = true;
        paidOut += amount;
        emit PaidOut(_payouts.length, to, ref, amount, label);
        _payouts.push(Payout({to: to, time: uint64(block.timestamp), amount: amount, ref: ref, label: label}));
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Stops payouts at once (guardian or admin). Money keeps coming in; only the admin opens payouts again.
    function pausePayouts() external {
        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian();
        payoutsPaused = true;
        emit PayoutsPaused(msg.sender);
    }

    function unpausePayouts() external onlyAdmin {
        payoutsPaused = false;
        emit PayoutsUnpaused(msg.sender);
    }

    function setGuardian(address g) external onlyAdmin {
        if (g == address(0)) revert ZeroAddress();
        emit GuardianChanged(guardian, g);
        guardian = g;
    }

    /// @notice Two-step admin change: the new admin accepts. Address 0 takes a proposal back.
    function proposeAdmin(address a) external onlyAdmin {
        pendingAdmin = a;
        emit AdminProposed(a);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin || msg.sender == address(0)) revert NotAdmin();
        emit AdminChanged(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }
}
