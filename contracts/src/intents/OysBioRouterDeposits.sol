// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";
import {Create2} from "oz54/utils/Create2.sol";
import {DepositTerms, IShieldEntrypoint, IShieldPool} from "./OysBioIntentDeposits.sol";

/// @notice The OysBio DeFi router functions a deposit address uses (Uniswap V2 Router02, contracts/vendor/uniswap-v2).
interface IRouterDepositsRouter {
    function WETH() external view returns (address);

    function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external;

    function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external payable;

    function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external;
}

/// @notice A synthetic Hyperlane warp route (HypERC20 of Hyperlane 12.3.0): its token is the route itself and
/// transferRemote burns the amount from the caller.
interface IRouterDepositsWarp {
    struct Quote {
        address token;
        uint256 amount;
    }

    function token() external view returns (address);

    function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) external view returns (Quote[] memory);

    function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) external payable returns (bytes32 messageId);
}

/// @notice The privacy pool entrypoint's deposit of a token (Privacy Pools by 0xbow): it pulls `value` from the caller.
interface IShieldEntrypointToken {
    function deposit(IERC20 asset, uint256 value, uint256 precommitment) external returns (uint256 commitment);
}

/// @notice The asset of a privacy pool (0xEeee...EEeE for the native coin).
interface IShieldPoolAsset {
    function ASSET() external view returns (address);
}

/// @title OysBio router deposit address
/// @notice One per quote, at an address known before it exists (CREATE2 from its terms). What reaches it, from a
/// wallet, from the bridge or from a private withdrawal of the privacy pool, can only be swapped through the OysBio DeFi
/// pools at or above the quoted minimum and delivered as the terms say, in one transaction, or sent back to the refund
/// address after the deadline. Nobody provides liquidity of their own: the price is the pools' price at execution. Only
/// the relayer of the factory (the quote service) executes: it chooses the path, sets the least it accepts at that moment
/// (never below the terms' minimum) and pays the gas. An open caller could route through a pool of its own and keep the
/// difference between the minimum and the market (OYS-267). The refund after the deadline is open to anyone, so a
/// relayer that does nothing can only delay a deposit, never keep it.
/// @dev No owner, no upgrade, no fee. After execute it holds nothing of the deposit; a coin or token sent here later
/// (or by mistake) goes to the refund address through refund().
contract RouterDepositAccount is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant PAY = 0;
    uint8 public constant BRIDGE = 1;
    uint8 public constant SHIELD = 2;
    address public constant NATIVE = address(0);
    /// @dev how a privacy pool names the native coin
    address private constant POOL_NATIVE = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;

    IRouterDepositsRouter public immutable router;
    address public immutable wrappedNative;
    IShieldEntrypoint public immutable entrypoint;
    IShieldPool public immutable privacyPool;
    bytes32 public immutable termsHash;
    /// @notice the factory that made this address: the only caller of execute, and it answers only to its relayer
    address public immutable factory;

    bool public done;

    /// @param caller the factory, called by its relayer (who pays the gas)
    /// @param amountIn what was swapped (all of the token in held here)
    /// @param amountOut what was delivered
    event Executed(bytes32 indexed termsHash, address indexed caller, uint256 amountIn, uint256 amountOut, bytes32 messageId);
    event Shielded(bytes32 indexed termsHash, uint256 amount, uint256 commitment);
    event Refunded(bytes32 indexed termsHash, address indexed token, uint256 amount, address to);
    /// @notice A coin that could not be paid to the refund address stays here; it never blocks the refund of a token.
    event RefundSkipped(bytes32 indexed termsHash, uint256 amount, address to);

    constructor(IRouterDepositsRouter router_, address wrappedNative_, IShieldEntrypoint entrypoint_, IShieldPool privacyPool_, bytes32 termsHash_) {
        router = router_;
        wrappedNative = wrappedNative_;
        entrypoint = entrypoint_;
        privacyPool = privacyPool_;
        termsHash = termsHash_;
        factory = msg.sender;
    }

    /// @dev deposits in the native coin, the router's payout of the coin, and the privacy pool's ragequit payment
    receive() external payable {}

    modifier withTerms(DepositTerms calldata t) {
        require(keccak256(abi.encode(t)) == termsHash, "RouterDeposit: not the terms of this address");
        _;
    }

    /// @notice Swaps all of `tokenIn` held here along `path` (empty when tokenIn equals tokenOut) and delivers at least
    /// `minOut` of `tokenOut` as the terms say. `minOut` is the relayer's limit for this moment, close to the pools' price,
    /// and never below the terms' `minAmountOut`: a swap placed around this one can take at most that small distance, not
    /// the whole slippage of the quote. msg.value pays the bridge fee of a BRIDGE action; what is not needed goes back to
    /// the caller. Only through the factory, by its relayer.
    function execute(DepositTerms calldata t, address[] calldata path, uint256 minOut) external payable nonReentrant withTerms(t) returns (uint256 amountOut) {
        require(msg.sender == factory, "RouterDeposit: only through the factory");
        require(!done, "RouterDeposit: already executed");
        require(block.timestamp <= t.deadline, "RouterDeposit: expired");
        require(minOut >= t.minAmountOut, "RouterDeposit: limit below the terms");
        _checkTerms(t);
        done = true;

        uint256 amountIn = t.tokenIn == NATIVE ? address(this).balance - msg.value : IERC20(t.tokenIn).balanceOf(address(this));
        require(amountIn > 0 && amountIn >= t.minAmountIn, "RouterDeposit: deposit below the minimum");

        // a token paid out on this chain goes straight to the recipient; everything else comes here first
        address receiver = t.action == PAY && t.tokenOut != NATIVE ? t.to : address(this);
        if (t.tokenIn == t.tokenOut) {
            require(path.length == 0, "RouterDeposit: no swap for the same token");
            amountOut = amountIn;
            if (receiver != address(this)) IERC20(t.tokenIn).safeTransfer(receiver, amountIn);
        } else {
            amountOut = _swap(t, path, amountIn, minOut, receiver);
        }
        require(amountOut >= minOut, "RouterDeposit: below the minimum out");

        uint256 budget = msg.value;
        bytes32 messageId;
        if (t.action == PAY) {
            if (t.tokenOut == NATIVE) {
                (bool ok, ) = payable(t.to).call{value: amountOut}("");
                require(ok, "RouterDeposit: payment failed");
            }
        } else if (t.action == BRIDGE) {
            uint256 fee;
            (messageId, fee) = _bridge(t, amountOut, budget);
            budget -= fee;
        } else {
            uint256 commitment;
            if (t.tokenOut == NATIVE) {
                commitment = entrypoint.deposit{value: amountOut}(t.precommitment);
            } else {
                // a token pool: the entrypoint pulls exactly this amount; nothing stays approved afterwards
                IERC20(t.tokenOut).forceApprove(address(entrypoint), amountOut);
                commitment = IShieldEntrypointToken(address(entrypoint)).deposit(IERC20(t.tokenOut), amountOut, t.precommitment);
                IERC20(t.tokenOut).forceApprove(address(entrypoint), 0);
            }
            emit Shielded(termsHash, amountOut, commitment);
        }
        // what is left of the fee budget goes back to the caller; anything else here stays for refund()
        if (budget > 0) {
            (bool ok, ) = payable(msg.sender).call{value: budget}("");
            require(ok, "RouterDeposit: fee refund failed");
        }
        emit Executed(termsHash, msg.sender, amountIn, amountOut, messageId);
    }

    /// @notice After the deadline, or after execution for anything sent here since, sends everything this address holds
    /// to `refundTo`. The coin of a deposit of the coin must arrive; any other coin here is sent if the refund address
    /// takes it and otherwise left (so a stray coin can never block the refund of a token).
    function refund(DepositTerms calldata t) external nonReentrant withTerms(t) {
        require(done || block.timestamp > t.deadline, "RouterDeposit: not refundable before the deadline");
        if (t.tokenIn != NATIVE) _sendToken(t.tokenIn, t.refundTo);
        if (t.tokenOut != NATIVE && t.tokenOut != t.tokenIn) _sendToken(t.tokenOut, t.refundTo);
        uint256 b = address(this).balance;
        if (b > 0) {
            (bool ok, ) = payable(t.refundTo).call{value: b}("");
            if (ok) emit Refunded(termsHash, NATIVE, b, t.refundTo);
            else if (t.tokenIn == NATIVE && !done) revert("RouterDeposit: refund failed");
            else emit RefundSkipped(termsHash, b, t.refundTo);
        }
    }

    /// @notice For a shield deposit that the privacy pool's association set does not take: this address is the
    /// depositor, so it exits the pool with the owner's ragequit proof and sends what comes back (the coin, or the
    /// pool's token) to `refundTo`.
    function ragequit(DepositTerms calldata t, IShieldPool.RagequitProof calldata proof) external nonReentrant withTerms(t) {
        require(t.action == SHIELD && done, "RouterDeposit: nothing shielded here");
        if (t.tokenOut == NATIVE) {
            uint256 before = address(this).balance;
            privacyPool.ragequit(proof);
            uint256 got = address(this).balance - before;
            (bool ok, ) = payable(t.refundTo).call{value: got}("");
            require(ok, "RouterDeposit: ragequit payment failed");
            emit Refunded(termsHash, NATIVE, got, t.refundTo);
        } else {
            IERC20 token = IERC20(t.tokenOut);
            uint256 before = token.balanceOf(address(this));
            privacyPool.ragequit(proof);
            uint256 got = token.balanceOf(address(this)) - before;
            token.safeTransfer(t.refundTo, got);
            emit Refunded(termsHash, t.tokenOut, got, t.refundTo);
        }
    }

    /// @dev the asset of the privacy pool, in the terms' notation (address(0) for the native coin)
    function _shieldAsset() private view returns (address a) {
        a = IShieldPoolAsset(address(privacyPool)).ASSET();
        if (a == POOL_NATIVE) a = NATIVE;
    }

    function _checkTerms(DepositTerms calldata t) private view {
        require(t.refundTo != address(0), "RouterDeposit: no refund address");
        if (t.action == PAY) {
            require(t.to != address(0) && t.destination == 0, "RouterDeposit: bad payout");
        } else if (t.action == BRIDGE) {
            require(t.destination != 0 && t.remoteRecipient != bytes32(0) && t.tokenOut != NATIVE, "RouterDeposit: bad bridge");
        } else if (t.action == SHIELD) {
            // the token delivered must be the pool's own asset (the native coin, or the token of a token pool)
            require(t.precommitment != 0 && address(entrypoint) != address(0) && t.tokenOut == _shieldAsset(), "RouterDeposit: bad shield");
        } else {
            revert("RouterDeposit: unknown action");
        }
    }

    /// @dev Swaps `amountIn` of the token in along `path`; returns what `to` received of the token out.
    function _swap(DepositTerms calldata t, address[] calldata path, uint256 amountIn, uint256 minOut, address to) private returns (uint256 out) {
        require(path.length >= 2, "RouterDeposit: path too short");
        require(path[0] == (t.tokenIn == NATIVE ? wrappedNative : t.tokenIn), "RouterDeposit: path must start at the token in");
        require(path[path.length - 1] == (t.tokenOut == NATIVE ? wrappedNative : t.tokenOut), "RouterDeposit: path must end at the token out");
        if (t.tokenOut == NATIVE) {
            uint256 before = address(this).balance;
            IERC20(t.tokenIn).forceApprove(address(router), amountIn);
            router.swapExactTokensForETHSupportingFeeOnTransferTokens(amountIn, minOut, path, address(this), t.deadline);
            IERC20(t.tokenIn).forceApprove(address(router), 0);
            out = address(this).balance - before;
        } else {
            IERC20 tokenOut = IERC20(t.tokenOut);
            uint256 before = tokenOut.balanceOf(to);
            if (t.tokenIn == NATIVE) {
                router.swapExactETHForTokensSupportingFeeOnTransferTokens{value: amountIn}(minOut, path, to, t.deadline);
            } else {
                IERC20(t.tokenIn).forceApprove(address(router), amountIn);
                router.swapExactTokensForTokensSupportingFeeOnTransferTokens(amountIn, minOut, path, to, t.deadline);
                IERC20(t.tokenIn).forceApprove(address(router), 0);
            }
            out = tokenOut.balanceOf(to) - before;
        }
    }

    /// @dev Sends `amount` of the synthetic route token through its route; the route may charge only a native fee, paid
    /// from `budget`. Returns the message and the fee paid.
    function _bridge(DepositTerms calldata t, uint256 amount, uint256 budget) private returns (bytes32 messageId, uint256 fee) {
        IRouterDepositsWarp route = IRouterDepositsWarp(t.tokenOut);
        require(route.token() == t.tokenOut, "RouterDeposit: route is not synthetic");
        IRouterDepositsWarp.Quote[] memory q = route.quoteTransferRemote(t.destination, t.remoteRecipient, amount);
        require(
            q.length == 3 && q[0].token == address(0) && q[1].token == t.tokenOut && q[1].amount == amount && q[2].amount == 0,
            "RouterDeposit: route charges a token fee"
        );
        fee = q[0].amount;
        require(budget >= fee, "RouterDeposit: bridge fee not covered");
        messageId = route.transferRemote{value: fee}(t.destination, t.remoteRecipient, amount);
    }

    function _sendToken(address token, address to) private {
        uint256 b = IERC20(token).balanceOf(address(this));
        if (b == 0) return;
        IERC20(token).safeTransfer(to, b);
        emit Refunded(termsHash, token, b, to);
    }
}

/// @title OysBio router deposit addresses
/// @notice Computes the deposit address of a quote before it exists, deploys it when funds arrive, and executes or
/// refunds it. Holds nothing and has no owner. Only `relayer`, fixed here, may execute; refunds are open to anyone. A new
/// relayer key means a new factory: quotes live for minutes, and earlier addresses stay refundable.
contract OysBioRouterDeposits {
    IRouterDepositsRouter public immutable router;
    address public immutable wrappedNative;
    IShieldEntrypoint public immutable entrypoint;
    IShieldPool public immutable privacyPool;
    /// @notice the key of the quote service, the only one that may execute deposit addresses (never change where they pay)
    address public immutable relayer;

    event AccountDeployed(address indexed account, bytes32 indexed termsHash);

    constructor(IRouterDepositsRouter router_, IShieldEntrypoint entrypoint_, IShieldPool privacyPool_, address relayer_) {
        require(address(router_).code.length > 0, "OysBioRouterDeposits: router is not a contract");
        require(relayer_ != address(0), "OysBioRouterDeposits: no relayer");
        address wrapped = router_.WETH();
        require(wrapped != address(0), "OysBioRouterDeposits: router without wrapped coin");
        router = router_;
        wrappedNative = wrapped;
        entrypoint = entrypoint_;
        privacyPool = privacyPool_;
        relayer = relayer_;
    }

    function termsHashOf(DepositTerms calldata t) public pure returns (bytes32) {
        return keccak256(abi.encode(t));
    }

    /// @notice The deposit address of a quote with these terms.
    function addressOf(DepositTerms calldata t) public view returns (address) {
        bytes32 h = termsHashOf(t);
        return Create2.computeAddress(h, keccak256(_initCode(h)));
    }

    function deploy(DepositTerms calldata t) public returns (RouterDepositAccount account) {
        bytes32 h = termsHashOf(t);
        address account_ = Create2.computeAddress(h, keccak256(_initCode(h)));
        if (account_.code.length == 0) {
            Create2.deploy(0, h, _initCode(h));
            emit AccountDeployed(account_, h);
        }
        return RouterDepositAccount(payable(account_));
    }

    /// @notice Executes the deposit address of `t` along `path` for at least `minOut`; only the relayer. Only what is left
    /// of this call's own msg.value comes back to the caller: a coin sent to this factory by mistake is not handed on.
    function execute(DepositTerms calldata t, address[] calldata path, uint256 minOut) external payable returns (address) {
        require(msg.sender == relayer, "OysBioRouterDeposits: only the relayer");
        uint256 held = address(this).balance - msg.value;
        RouterDepositAccount account = deploy(t);
        account.execute{value: msg.value}(t, path, minOut);
        uint256 back = address(this).balance - held;
        if (back > 0) {
            (bool ok, ) = payable(msg.sender).call{value: back}("");
            require(ok, "OysBioRouterDeposits: fee refund failed");
        }
        return address(account);
    }

    /// @notice Open to anyone after the deadline (or after execution): it only ever pays `refundTo`.
    function refund(DepositTerms calldata t) external returns (address) {
        RouterDepositAccount account = deploy(t);
        account.refund(t);
        return address(account);
    }

    /// @dev the leftover fee budget of an account comes back here before it is passed on
    receive() external payable {}

    function _initCode(bytes32 h) private view returns (bytes memory) {
        return abi.encodePacked(type(RouterDepositAccount).creationCode, abi.encode(router, wrappedNative, entrypoint, privacyPool, h));
    }
}
