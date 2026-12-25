// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio Pay (payments for oysbio.com)
/// @notice Takes payments in OYS, the native coin, for oysbio.com: balance top-ups and the monthly plans (Standard,
///         Premium). Every payment carries two labels: `ref`, the hash of the top-up code that oysbio.com showed the
///         payer, and `product`, a short label of what is paid for. The contract emits them in a `Paid` event, which
///         oysbio.com reads to credit the right account. The coins stay here until the owner withdraws them.
///         The contract does not check prices: oysbio.com credits by the amount and the product of each payment.
///         ref     = keccak256(bytes("oysbio.com|" + code)), code matching ^[a-z0-9-]{4,64}$ (see refOf). No email
///                   address and no other personal data ever goes on chain.
///         product = the ASCII label right-padded with zero bytes to 32 bytes, for example PRODUCT_TOPUP.
/// @dev No upgrade, no self-destruct and no way to renounce ownership. Coins sent without `pay` (a plain transfer, an
///      unknown call) are refused, because oysbio.com could not credit a payment without a ref. The owner can stop new
///      payments (`setPaused`) but can always withdraw, also while paused. The owner changes in two steps: the current
///      owner names the next one, who must accept. Tokens (ERC-20) are not a way to pay; tokens sent here by mistake can
///      be sent on by the owner with `rescueToken`. OYS leaves only through `withdraw`.
contract OysBioPay {
    string public constant VERSION = "1.0.0";

    /// @notice Product label of a balance top-up on oysbio.com.
    bytes32 public constant PRODUCT_TOPUP = "oysbio.com/topup";
    /// @notice Product label of the Standard plan (oysbio.com asks 25 OYS a month; the contract does not check it).
    bytes32 public constant PRODUCT_STANDARD = "oysbio.com/standard";
    /// @notice Product label of the Premium plan (oysbio.com asks 50 OYS a month; the contract does not check it).
    bytes32 public constant PRODUCT_PREMIUM = "oysbio.com/premium";

    /// @notice The only account that can withdraw, pause and hand over ownership.
    address public owner;
    /// @notice The account named by the owner to take over; it becomes owner when it calls acceptOwnership().
    address public pendingOwner;
    /// @notice True while new payments are refused. Withdrawals always work.
    bool public paused;
    bool private busy;

    /// @notice One payment: `amount` wei of OYS from `payer` for `product`, to be credited by oysbio.com under `ref`.
    event Paid(address indexed payer, bytes32 indexed ref, bytes32 indexed product, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event Paused(bool paused);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    /// @notice `amount` of the token `token`, sent here by mistake, was sent on to `to` by the owner.
    event TokenRescued(address indexed token, address indexed to, uint256 amount);

    error NotOwner();
    error NotPendingOwner();
    error ZeroAddress();
    error ZeroAmount();
    error ZeroRef();
    error ZeroProduct();
    error IsPaused();
    error InsufficientBalance(uint256 available, uint256 wanted);
    error TransferFailed();
    error Busy();
    error DirectPayment();
    error BadCode();
    error TokenHasNoCode();
    error TokenTransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (busy) revert Busy();
        busy = true;
        _;
        busy = false;
    }

    constructor(address owner_) {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    /// @dev Every payment must name its ref and product, so coins without a call (or with an unknown one) are refused.
    receive() external payable {
        revert DirectPayment();
    }

    fallback() external payable {
        revert DirectPayment();
    }

    // ------------------------------------------------------------------ payments

    /// @notice Pays `msg.value` wei of OYS for `product`, to be credited under `ref`. The coins stay in this contract.
    /// @param ref keccak256(bytes("oysbio.com|" + code)) of the top-up code oysbio.com showed (see refOf); never zero.
    /// @param product The product label, for example PRODUCT_TOPUP, PRODUCT_STANDARD or PRODUCT_PREMIUM; never zero.
    function pay(bytes32 ref, bytes32 product) external payable {
        if (paused) revert IsPaused();
        if (msg.value == 0) revert ZeroAmount();
        if (ref == bytes32(0)) revert ZeroRef();
        if (product == bytes32(0)) revert ZeroProduct();
        emit Paid(msg.sender, ref, product, msg.value);
    }

    /// @notice The ref of a top-up code: keccak256(bytes("oysbio.com|" + code)). Reverts with BadCode unless the code
    ///         is 4 to 64 characters of a-z, 0-9 and '-' (oysbio.com lower-cases the code before hashing it).
    function refOf(string calldata code) external pure returns (bytes32) {
        bytes calldata b = bytes(code);
        if (b.length < 4 || b.length > 64) revert BadCode();
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            if (!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c == 0x2d)) revert BadCode();
        }
        return keccak256(abi.encodePacked("oysbio.com|", code));
    }

    /// @notice What the contract holds now, in wei of OYS.
    function balance() external view returns (uint256) {
        return address(this).balance;
    }

    // ------------------------------------------------------------------ owner

    /// @notice Sends `amount` wei of OYS to `to`. Works while paused.
    function withdraw(address payable to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 available = address(this).balance;
        if (amount > available) revert InsufficientBalance(available, amount);
        emit Withdrawn(to, amount);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    /// @notice Sends `amount` of the ERC-20 token `token` held by this contract (sent here by mistake) to `to`. Works
    ///         while paused. Accepts tokens that return true and tokens that return nothing (USDT style); reverts when
    ///         the token returns anything else or reverts. OYS, the native coin, is not a token here: use withdraw.
    function rescueToken(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (token.code.length == 0) revert TokenHasNoCode();
        emit TokenRescued(token, to, amount);
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        if (!ok) revert TokenTransferFailed();
        if (ret.length != 0) {
            if (ret.length < 32 || abi.decode(ret, (uint256)) != 1) revert TokenTransferFailed();
        }
    }

    /// @notice Stops (true) or reopens (false) new payments. Never stops withdrawals.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit Paused(paused_);
    }

    /// @notice Names the next owner, who must call acceptOwnership(). address(0) withdraws an open offer.
    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    /// @notice The named account takes over as owner. With no open offer (pendingOwner is zero) nobody can accept.
    function acceptOwnership() external {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }
}
