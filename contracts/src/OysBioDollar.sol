// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "oz54/token/ERC20/ERC20.sol";
import {ERC20Permit} from "oz54/token/ERC20/extensions/ERC20Permit.sol";

/// @title OysBio Dollar
/// @notice A dollar coin on OysBio Chain. One coin stands for one dollar coin (such as USDC) that lies in the reserve, a
///         public address on another chain.
///
///         In. Somebody pays dollar coins into the reserve; the minter then creates the same amount here and names the
///         payment. One payment can be used once, and new coins never lift the total above `cap`.
///
///         Out. A holder calls `redeem`: the coins are burned at once and the amount is owed to the address the holder names
///         on the chain of the reserve. Whoever holds the reserve pays there, and the minter records the payment with
///         `settle`, or gives the coins back with `giveBack` when the payment cannot be made. After `redeem` the holder
///         depends on them: this contract sets no deadline and cannot pay by itself.
///
///         A payment is named by the hash of its transaction and by the field `logIndex` of the receipt (counted in the block,
///         not in the transaction) of the Transfer event of the dollar coin, read after the block is final. The minter must
///         always take it from the receipt: this contract cannot see the other chain and accepts any number.
///
///         The reserve must hold at least `liabilities()`: the coins in circulation and what is still owed. Anybody can compare
///         the two. After a move to another reserve, redemptions that were asked before it are still paid on the old chain.
///
///         Transfers have no fee and nobody can stop them, freeze an address or take coins. The guardian can stop every
///         creation of coins (`mint` and `giveBack`) and nothing else; only the admin opens it again. There is no upgrade. The admin can
///         change the picture and the description of the coin, but not its name, its symbol or a rule.
contract OysBioDollar is ERC20, ERC20Permit {
    string public constant VERSION = "1.1.0";
    /// @notice `minRedeem` can never be set above this.
    uint256 public constant MAX_MIN_REDEEM = 1_000e6;

    enum Status {
        None,
        Owed,
        Paid,
        GivenBack
    }

    struct Reserve {
        uint64 chainId;
        address token; // the dollar coin, with 6 decimals
        address holder; // where it lies
    }

    struct Redemption {
        address from; // who burned the coins here
        uint64 time;
        Status status;
        address to; // who gets the dollar coins there
        uint64 chainId;
        address token;
        uint256 amount;
        bytes32 payment; // the transfer that paid it: transaction and log index
        uint256 logIndex;
    }

    address public admin;
    address public pendingAdmin;
    address public minter;
    address public guardian;
    bool public mintingPaused;
    uint256 public cap;
    uint256 public owed;
    /// @notice The smallest amount `redeem` takes.
    uint256 public minRedeem = 10e6;
    Reserve public reserve;

    /// @notice Payments that were used, in either direction (`paymentKey`).
    mapping(bytes32 key => bool) public paymentUsed;
    Redemption[] private _redemptions;
    string private _about;

    event Minted(address indexed to, uint256 amount, uint64 indexed chainId, address token, bytes32 indexed payment, uint256 logIndex);
    event RedeemRequested(uint256 indexed id, address indexed from, address indexed to, uint256 amount, uint64 chainId, address token);
    event RedeemPaid(uint256 indexed id, bytes32 indexed payment, uint256 logIndex);
    event RedeemGivenBack(uint256 indexed id, address indexed from, uint256 amount);
    event CapChanged(uint256 previous, uint256 current);
    event MinRedeemChanged(uint256 previous, uint256 current);
    event ReserveChanged(uint64 indexed chainId, address indexed token, address indexed holder);
    event MintingPaused(address indexed by);
    event MintingUnpaused(address indexed by);
    event MinterChanged(address indexed previous, address indexed current);
    event GuardianChanged(address indexed previous, address indexed current);
    event ContractURIUpdated();
    event AdminProposed(address indexed proposed);
    event AdminChanged(address indexed previous, address indexed current);

    error ZeroAddress();
    error ZeroAmount();
    error NotAdmin();
    error NotMinter();
    error NotGuardian();
    error MintingIsPaused();
    error BadPayment();
    error PaymentUsed(bytes32 payment, uint256 logIndex);
    error AboveCap(uint256 asked, uint256 free);
    error TooSmall(uint256 amount, uint256 least);
    error BadRecipient();
    error BadReserve();
    error OtherChain(uint64 asked, uint64 current);
    error MinRedeemTooHigh(uint256 asked, uint256 most);
    error NotOwed(uint256 id);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyMinter() {
        if (msg.sender != minter) revert NotMinter();
        _;
    }

    constructor(
        string memory name_,
        string memory symbol_,
        string memory contractURI_,
        address admin_,
        address minter_,
        address guardian_,
        uint256 cap_,
        Reserve memory reserve_
    ) ERC20(name_, symbol_) ERC20Permit(name_) {
        if (admin_ == address(0) || minter_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        _about = contractURI_;
        admin = admin_;
        minter = minter_;
        guardian = guardian_;
        cap = cap_;
        emit AdminChanged(address(0), admin_);
        emit MinterChanged(address(0), minter_);
        emit GuardianChanged(address(0), guardian_);
        emit CapChanged(0, cap_);
        _setReserve(reserve_);
    }

    // ---- views ----

    /// @notice 6, like USDC and USDT.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice ERC-7572: picture and description of the coin.
    function contractURI() external view returns (string memory) {
        return _about;
    }

    /// @notice What the reserve has to hold: the coins in circulation and what is owed to people who redeemed.
    function liabilities() public view returns (uint256) {
        return totalSupply() + owed;
    }

    function redemptionCount() external view returns (uint256) {
        return _redemptions.length;
    }

    function redemption(uint256 id) external view returns (Redemption memory) {
        return _redemptions[id];
    }

    // ---- holders ----

    /// @notice Burns `amount` coins of the caller and asks for the same amount of dollar coins, for `to`, on the chain of the
    ///         reserve. `chainId` is the chain the caller expects; if the reserve has moved, nothing happens. No pause stops it.
    function redeem(uint256 amount, address to, uint64 chainId) external returns (uint256 id) {
        if (amount < minRedeem) revert TooSmall(amount, minRedeem);
        Reserve memory r = _reserveOn(chainId);
        if (to == address(0) || to == r.token || to == r.holder) revert BadRecipient();
        _burn(msg.sender, amount);
        owed += amount;
        id = _redemptions.length;
        _redemptions.push(Redemption(msg.sender, uint64(block.timestamp), Status.Owed, to, r.chainId, r.token, amount, 0, 0));
        emit RedeemRequested(id, msg.sender, to, amount, r.chainId, r.token);
    }

    // ---- minter ----

    /// @notice Creates coins for one payment into the reserve on `chainId`. `to` must be the payer or an address the payer
    ///         named: payments are public, and anybody can point at the payment of somebody else.
    function mint(address to, uint256 amount, uint64 chainId, bytes32 payment, uint256 logIndex) external onlyMinter {
        if (mintingPaused) revert MintingIsPaused();
        if (amount == 0) revert ZeroAmount();
        Reserve memory r = _reserveOn(chainId);
        uint256 used = liabilities();
        uint256 free = cap > used ? cap - used : 0;
        if (amount > free) revert AboveCap(amount, free);
        _use(chainId, payment, logIndex);
        _mint(to, amount);
        emit Minted(to, amount, chainId, r.token, payment, logIndex);
    }

    function paymentKey(uint64 chainId, bytes32 payment, uint256 logIndex) public pure returns (bytes32) {
        return keccak256(abi.encode(chainId, payment, logIndex));
    }

    /// @notice Records the transfer that paid a redemption on the other chain. One transfer pays one redemption.
    function settle(uint256 id, bytes32 payment, uint256 logIndex) external onlyMinter {
        Redemption storage r = _take(id);
        _use(r.chainId, payment, logIndex);
        r.status = Status.Paid;
        r.payment = payment;
        r.logIndex = logIndex;
        emit RedeemPaid(id, payment, logIndex);
    }

    /// @notice Gives the coins of a redemption that was not paid, and will not be, back to the holder who burned them. The cap
    ///         does not stand in the way: the coins count as liabilities already.
    function giveBack(uint256 id) external onlyMinter {
        if (mintingPaused) revert MintingIsPaused();
        Redemption storage r = _take(id);
        r.status = Status.GivenBack;
        _mint(r.from, r.amount);
        emit RedeemGivenBack(id, r.from, r.amount);
    }

    function _take(uint256 id) private returns (Redemption storage r) {
        if (id >= _redemptions.length || _redemptions[id].status != Status.Owed) revert NotOwed(id);
        r = _redemptions[id];
        owed -= r.amount;
    }

    function _use(uint64 chainId, bytes32 payment, uint256 logIndex) private {
        if (payment == 0) revert BadPayment();
        bytes32 key = paymentKey(chainId, payment, logIndex);
        if (paymentUsed[key]) revert PaymentUsed(payment, logIndex);
        paymentUsed[key] = true;
    }

    function _reserveOn(uint64 chainId) private view returns (Reserve memory r) {
        r = reserve;
        if (r.chainId != chainId) revert OtherChain(chainId, r.chainId);
    }

    // ---- guardian ----

    function pauseMinting() external {
        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian();
        mintingPaused = true;
        emit MintingPaused(msg.sender);
    }

    // ---- admin ----

    function unpauseMinting() external onlyAdmin {
        mintingPaused = false;
        emit MintingUnpaused(msg.sender);
    }

    /// @notice The most that may be in circulation and owed together. A cap below that takes nothing away; it only stops new
    ///         coins.
    function setCap(uint256 cap_) external onlyAdmin {
        emit CapChanged(cap, cap_);
        cap = cap_;
    }

    /// @notice The smallest redemption, at most MAX_MIN_REDEEM, so it can never close the way out.
    function setMinRedeem(uint256 amount) external onlyAdmin {
        if (amount > MAX_MIN_REDEEM) revert MinRedeemTooHigh(amount, MAX_MIN_REDEEM);
        emit MinRedeemChanged(minRedeem, amount);
        minRedeem = amount;
    }

    /// @notice Names another reserve. Redemptions that are open keep the chain and the coin they were asked with. The dollar
    ///         coin there must have 6 decimals, which cannot be checked from here.
    function setReserve(Reserve calldata reserve_) external onlyAdmin {
        _setReserve(reserve_);
    }

    /// @notice Another picture and description (ERC-7572). It changes nothing for the coins.
    function setContractURI(string calldata contractURI_) external onlyAdmin {
        _about = contractURI_;
        emit ContractURIUpdated();
    }

    function setMinter(address minter_) external onlyAdmin {
        if (minter_ == address(0)) revert ZeroAddress();
        emit MinterChanged(minter, minter_);
        minter = minter_;
    }

    function setGuardian(address guardian_) external onlyAdmin {
        if (guardian_ == address(0)) revert ZeroAddress();
        emit GuardianChanged(guardian, guardian_);
        guardian = guardian_;
    }

    function proposeAdmin(address proposed) external onlyAdmin {
        pendingAdmin = proposed;
        emit AdminProposed(proposed);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotAdmin();
        emit AdminChanged(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }

    function _setReserve(Reserve memory r) private {
        if (r.chainId == 0 || r.chainId == block.chainid || r.token == address(0) || r.holder == address(0) || r.token == r.holder) revert BadReserve();
        reserve = r;
        emit ReserveChanged(r.chainId, r.token, r.holder);
    }

    /// @dev Coins sent to this contract would be lost, so it takes none.
    function _update(address from, address to, uint256 value) internal override {
        if (to == address(this)) revert BadRecipient();
        super._update(from, to, value);
    }
}
