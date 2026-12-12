// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";
import {Create2} from "oz54/utils/Create2.sol";

/// @notice The terms of one remote deposit address (on the chain the OysBio bridge connects to, Base): what it does
/// with the ETH that reaches it.
struct RemoteTerms {
    /// ACROSS (0): on to another chain through Across; WARP (1): to OysBio Chain through the OysBio bridge; PAY (2): all
    /// of it to one address on this chain (a NEAR Intents 1Click deposit address, whose quote fixes the rest)
    uint8 action;
    /// the smallest deposit it acts on
    uint256 minAmountIn;
    /// ACROSS: the chain the recipient is on; WARP, PAY: 0
    uint256 destinationChainId;
    /// ACROSS: the recipient there; WARP: the address on OysBio Chain (an OysBio deposit address); PAY: the address paid
    address recipient;
    /// ACROSS: the wrapped coin of the destination chain (Across pays a wallet the coin itself); WARP, PAY: 0
    address outputToken;
    /// ACROSS: the least the recipient may get; WARP, PAY: 0
    uint256 minAmountOut;
    /// on this chain: where a refund goes, and the depositor of the Across deposit (Across pays an unfilled deposit back
    /// there after its fill deadline)
    address refundTo;
    uint256 deadline;
    bytes32 quoteId;
}

/// @notice The relay parameters of a fresh Across quote (app.across.to/api/suggested-fees), chosen when the deposit is
/// made. They decide only how fast and at what fee Across fills; never who is paid, on which chain or in what token.
struct AcrossQuote {
    uint256 outputAmount;
    address exclusiveRelayer;
    uint32 quoteTimestamp;
    uint32 fillDeadline;
    /// seconds of exclusivity for the exclusive relayer (0 for none)
    uint32 exclusivityDeadline;
}

/// @notice The Across SpokePool functions a remote deposit address uses (Across V3 SpokePool; the address form of
/// deposit, kept by every later version).
interface IAcrossSpokePool {
    function wrappedNativeToken() external view returns (address);

    function depositV3(
        address depositor,
        address recipient,
        address inputToken,
        address outputToken,
        uint256 inputAmount,
        uint256 outputAmount,
        uint256 destinationChainId,
        address exclusiveRelayer,
        uint32 quoteTimestamp,
        uint32 fillDeadline,
        uint32 exclusivityDeadline,
        bytes calldata message
    ) external payable;
}

interface IRemoteWrappedNative {
    function withdraw(uint256 amount) external;
}

/// @notice A native-coin Hyperlane warp route (HypNative of Hyperlane 12.3.0): transferRemote takes the amount and the
/// fee in the coin; quoteTransferRemote returns the native fee, the amount (plus any route fee) and any external fee.
interface IRemoteWarp {
    struct Quote {
        address token;
        uint256 amount;
    }

    function token() external view returns (address);

    function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) external view returns (Quote[] memory);

    function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) external payable returns (bytes32 messageId);
}

/// @title OysBio remote deposit address
/// @notice One per quote, at an address known before it exists (CREATE2 from its terms), on the chain the OysBio bridge
/// connects to. The ETH that reaches it (or the wrapped ETH Across pays a contract) can only be sent on as its terms say,
/// in full and in one transaction: through Across to the recipient on the destination chain at no less than the
/// terms' minimum, or through the OysBio bridge to the address on OysBio Chain; or, after the deadline, back to the
/// refund address. Nobody provides liquidity of their own: Across relayers fill at their quoted fee. Only the relayer of
/// the factory (the quote service) executes: it picks the relay parameters of a fresh quote and pays the gas. An open
/// caller could name itself the exclusive relayer at exactly the minimum and keep the rest (OYS-267). The refund after
/// the deadline is open to anyone, so a relayer that does nothing can only delay a deposit, never keep it.
/// @dev No owner, no upgrade, no fee. After execute it holds nothing of the deposit; ETH sent here later (or by mistake)
/// goes to the refund address through refund(), a token through refundToken().
contract RemoteDepositAccount is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant ACROSS = 0;
    uint8 public constant WARP = 1;
    /// @notice all of it to one address (a NEAR Intents 1Click deposit address): the router of the far chains Across
    /// does not reach (Bitcoin, Solana, TRON and others)
    uint8 public constant PAY = 2;
    /// @notice the longest an Across deposit made here may wait for a fill before Across pays it back to the refund
    /// address
    uint256 public constant MAX_FILL_WINDOW = 3 hours;
    /// @notice the longest exclusivity a quote may give one relayer
    uint32 public constant MAX_EXCLUSIVITY = 600;

    IAcrossSpokePool public immutable spokePool;
    address public immutable wrappedNative;
    IRemoteWarp public immutable warp;
    /// @notice the Hyperlane domain of OysBio Chain
    uint32 public immutable homeDomain;
    bytes32 public immutable termsHash;
    /// @notice the factory that made this address: the only caller of execute, and it answers only to its relayer
    address public immutable factory;

    bool public done;

    /// @param caller the factory, called by its relayer (who pays the gas)
    /// @param amountIn the ETH sent on (all of it)
    /// @param amountOut what the recipient gets: the Across output amount, or the amount bridged
    /// @param messageId the bridge message (WARP), or zero (ACROSS: the deposit is found by this transaction)
    event Executed(bytes32 indexed termsHash, address indexed caller, uint256 amountIn, uint256 amountOut, bytes32 messageId);
    event Refunded(bytes32 indexed termsHash, address indexed token, uint256 amount, address to);
    /// @notice ETH that could not be paid to the refund address after execution stays here.
    event RefundSkipped(bytes32 indexed termsHash, uint256 amount, address to);

    constructor(IAcrossSpokePool spokePool_, address wrappedNative_, IRemoteWarp warp_, uint32 homeDomain_, bytes32 termsHash_) {
        spokePool = spokePool_;
        wrappedNative = wrappedNative_;
        warp = warp_;
        homeDomain = homeDomain_;
        termsHash = termsHash_;
        factory = msg.sender;
    }

    /// @dev deposits, the unwrapping of wrapped ETH, and a payout of an unfilled Across deposit sent here
    receive() external payable {}

    modifier withTerms(RemoteTerms calldata t) {
        require(keccak256(abi.encode(t)) == termsHash, "RemoteDeposit: not the terms of this address");
        _;
    }

    /// @notice Sends all the ETH held here (wrapped ETH is unwrapped first) as the terms say. For ACROSS, `q` is a fresh
    /// Across quote for this amount; for WARP it is ignored and msg.value pays the bridge fee, what is not needed going
    /// back to the caller. Only through the factory, by its relayer.
    function execute(RemoteTerms calldata t, AcrossQuote calldata q) external payable nonReentrant withTerms(t) returns (uint256 amountOut) {
        require(msg.sender == factory, "RemoteDeposit: only through the factory");
        require(!done, "RemoteDeposit: already executed");
        require(block.timestamp <= t.deadline, "RemoteDeposit: expired");
        _checkTerms(t);
        done = true;

        _unwrap();
        uint256 amountIn = address(this).balance - msg.value;
        require(amountIn > 0 && amountIn >= t.minAmountIn, "RemoteDeposit: deposit below the minimum");

        uint256 budget = msg.value;
        bytes32 messageId;
        if (t.action == ACROSS) {
            require(q.outputAmount >= t.minAmountOut, "RemoteDeposit: below the minimum out");
            require(q.outputAmount <= amountIn, "RemoteDeposit: output above the input");
            require(q.fillDeadline > block.timestamp && q.fillDeadline <= block.timestamp + MAX_FILL_WINDOW, "RemoteDeposit: bad fill deadline");
            require(q.exclusivityDeadline <= MAX_EXCLUSIVITY, "RemoteDeposit: exclusivity too long");
            amountOut = q.outputAmount;
            _across(t, q, amountIn);
        } else if (t.action == WARP) {
            uint256 fee;
            (messageId, fee) = _bridge(t, amountIn, budget);
            budget -= fee;
            amountOut = amountIn;
        } else {
            // PAY: all of it to the one address of the terms (a NEAR Intents deposit address, which swaps it and
            // delivers it to the recipient on the far chain, or pays it back to the refund address of its quote)
            (bool ok, ) = payable(t.recipient).call{value: amountIn}("");
            require(ok, "RemoteDeposit: payment failed");
            amountOut = amountIn;
        }
        // what is left of the fee budget goes back to the caller; nothing of the deposit stays here
        if (budget > 0) {
            (bool ok, ) = payable(msg.sender).call{value: budget}("");
            require(ok, "RemoteDeposit: fee refund failed");
        }
        emit Executed(termsHash, msg.sender, amountIn, amountOut, messageId);
    }

    /// @notice After the deadline, or after execution for anything sent here since, sends all the ETH here (wrapped ETH
    /// unwrapped) to `refundTo`. Before execution the payment must arrive; afterwards ETH the refund address refuses
    /// stays here.
    function refund(RemoteTerms calldata t) external nonReentrant withTerms(t) {
        require(done || block.timestamp > t.deadline, "RemoteDeposit: not refundable before the deadline");
        _unwrap();
        uint256 b = address(this).balance;
        if (b == 0) return;
        (bool ok, ) = payable(t.refundTo).call{value: b}("");
        if (ok) emit Refunded(termsHash, address(0), b, t.refundTo);
        else if (!done) revert("RemoteDeposit: refund failed");
        else emit RefundSkipped(termsHash, b, t.refundTo);
    }

    /// @notice After the deadline or after execution: a token sent here by mistake goes to `refundTo`.
    function refundToken(RemoteTerms calldata t, IERC20 token) external nonReentrant withTerms(t) {
        require(done || block.timestamp > t.deadline, "RemoteDeposit: not refundable before the deadline");
        uint256 b = token.balanceOf(address(this));
        if (b == 0) return;
        token.safeTransfer(t.refundTo, b);
        emit Refunded(termsHash, address(token), b, t.refundTo);
    }

    /// @dev The Across deposit of `amountIn` ETH: depositV3(depositor, recipient, inputToken, outputToken, inputAmount,
    /// outputAmount, destinationChainId, exclusiveRelayer, quoteTimestamp, fillDeadline, exclusivityDeadline, message),
    /// with an empty message. The depositor named is the refund address: Across pays an unfilled deposit back there,
    /// and only it can sign a speed-up of this deposit. Encoded in two halves (twelve arguments do not fit the stack at
    /// once); the last two words are the offset of the empty message and its length.
    function _across(RemoteTerms calldata t, AcrossQuote calldata q, uint256 amountIn) private {
        bytes memory head = abi.encode(t.refundTo, t.recipient, wrappedNative, t.outputToken, amountIn, q.outputAmount);
        bytes memory tail = abi.encode(t.destinationChainId, q.exclusiveRelayer, q.quoteTimestamp, q.fillDeadline, q.exclusivityDeadline, uint256(12 * 32), uint256(0));
        (bool ok, bytes memory ret) = address(spokePool).call{value: amountIn}(abi.encodePacked(IAcrossSpokePool.depositV3.selector, head, tail));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    function _unwrap() private {
        uint256 w = IERC20(wrappedNative).balanceOf(address(this));
        if (w > 0) IRemoteWrappedNative(wrappedNative).withdraw(w);
    }

    function _checkTerms(RemoteTerms calldata t) private view {
        require(t.refundTo != address(0) && t.recipient != address(0), "RemoteDeposit: no recipient or refund address");
        if (t.action == ACROSS) {
            require(
                t.destinationChainId != 0 && t.destinationChainId != block.chainid && t.outputToken != address(0) && t.minAmountOut > 0,
                "RemoteDeposit: bad Across transfer"
            );
        } else if (t.action == WARP) {
            require(
                address(warp) != address(0) && t.destinationChainId == 0 && t.outputToken == address(0) && t.minAmountOut == 0,
                "RemoteDeposit: bad bridge transfer"
            );
        } else if (t.action == PAY) {
            require(t.destinationChainId == 0 && t.outputToken == address(0) && t.minAmountOut == 0, "RemoteDeposit: bad payment");
        } else {
            revert("RemoteDeposit: unknown action");
        }
    }

    /// @dev Sends `amount` of ETH through the native warp route to the recipient on OysBio Chain; the route may charge
    /// only a native fee, paid from `budget`. Returns the message and the fee paid.
    function _bridge(RemoteTerms calldata t, uint256 amount, uint256 budget) private returns (bytes32 messageId, uint256 fee) {
        bytes32 to = bytes32(uint256(uint160(t.recipient)));
        IRemoteWarp.Quote[] memory q = warp.quoteTransferRemote(homeDomain, to, amount);
        require(
            q.length == 3 && q[0].token == address(0) && q[1].token == address(0) && q[1].amount == amount && q[2].amount == 0,
            "RemoteDeposit: route charges a fee on the amount"
        );
        fee = q[0].amount;
        require(budget >= fee, "RemoteDeposit: bridge fee not covered");
        messageId = warp.transferRemote{value: amount + fee}(homeDomain, to, amount);
    }
}

/// @title OysBio remote deposit addresses
/// @notice On the chain the OysBio bridge connects to (Base): computes the deposit address of a quote before it exists,
/// deploys it when funds arrive, and executes or refunds it. Holds nothing and has no owner. Only `relayer`, fixed here,
/// may execute; refunds are open to anyone.
contract OysBioRemoteDeposits {
    IAcrossSpokePool public immutable spokePool;
    address public immutable wrappedNative;
    IRemoteWarp public immutable warp;
    uint32 public immutable homeDomain;
    /// @notice the key of the quote service, the only one that may execute deposit addresses (never change where they pay)
    address public immutable relayer;

    event AccountDeployed(address indexed account, bytes32 indexed termsHash);

    /// @param warp_ the native warp route of the OysBio bridge on this chain (address(0): Across transfers only)
    /// @param homeDomain_ the Hyperlane domain of OysBio Chain
    /// @param relayer_ the key of the quote service
    constructor(IAcrossSpokePool spokePool_, IRemoteWarp warp_, uint32 homeDomain_, address relayer_) {
        require(relayer_ != address(0), "OysBioRemoteDeposits: no relayer");
        require(address(spokePool_).code.length > 0, "OysBioRemoteDeposits: spoke pool is not a contract");
        address wrapped = spokePool_.wrappedNativeToken();
        require(wrapped.code.length > 0, "OysBioRemoteDeposits: no wrapped coin");
        if (address(warp_) != address(0)) {
            require(address(warp_).code.length > 0 && warp_.token() == address(0), "OysBioRemoteDeposits: not a native warp route");
            require(homeDomain_ != 0 && homeDomain_ != block.chainid, "OysBioRemoteDeposits: bad home domain");
        }
        spokePool = spokePool_;
        wrappedNative = wrapped;
        warp = warp_;
        homeDomain = homeDomain_;
        relayer = relayer_;
    }

    function termsHashOf(RemoteTerms calldata t) public pure returns (bytes32) {
        return keccak256(abi.encode(t));
    }

    /// @notice The deposit address of a quote with these terms.
    function addressOf(RemoteTerms calldata t) public view returns (address) {
        bytes32 h = termsHashOf(t);
        return Create2.computeAddress(h, keccak256(_initCode(h)));
    }

    function deploy(RemoteTerms calldata t) public returns (RemoteDepositAccount account) {
        bytes32 h = termsHashOf(t);
        address account_ = Create2.computeAddress(h, keccak256(_initCode(h)));
        if (account_.code.length == 0) {
            Create2.deploy(0, h, _initCode(h));
            emit AccountDeployed(account_, h);
        }
        return RemoteDepositAccount(payable(account_));
    }

    /// @notice Executes the deposit address of `t`; only the relayer. Only what is left of this call's own msg.value comes back to the
    /// caller: ETH sent to this factory by mistake is not handed to whoever calls next.
    function execute(RemoteTerms calldata t, AcrossQuote calldata q) external payable returns (address) {
        require(msg.sender == relayer, "OysBioRemoteDeposits: only the relayer");
        uint256 held = address(this).balance - msg.value;
        RemoteDepositAccount account = deploy(t);
        account.execute{value: msg.value}(t, q);
        uint256 back = address(this).balance - held;
        if (back > 0) {
            (bool ok, ) = payable(msg.sender).call{value: back}("");
            require(ok, "OysBioRemoteDeposits: fee refund failed");
        }
        return address(account);
    }

    function refund(RemoteTerms calldata t) external returns (address) {
        RemoteDepositAccount account = deploy(t);
        account.refund(t);
        return address(account);
    }

    function refundToken(RemoteTerms calldata t, IERC20 token) external returns (address) {
        RemoteDepositAccount account = deploy(t);
        account.refundToken(t, token);
        return address(account);
    }

    /// @dev the leftover fee budget of an account comes back here before it is passed on
    receive() external payable {}

    function _initCode(bytes32 h) private view returns (bytes memory) {
        return abi.encodePacked(type(RemoteDepositAccount).creationCode, abi.encode(spokePool, wrappedNative, warp, homeDomain, h));
    }
}
