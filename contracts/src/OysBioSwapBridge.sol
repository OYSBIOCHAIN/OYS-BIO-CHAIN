// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice The OysBio DeFi router functions this contract uses (Uniswap V2 Router02, contracts/vendor/uniswap-v2).
interface IOysBioDexRouter {
    function WETH() external view returns (address);

    function swapExactETHForTokensSupportingFeeOnTransferTokens(
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external payable;

    function swapExactTokensForTokensSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

/// @notice A Hyperlane warp route (TokenRouter of Hyperlane 12.3.0). Only synthetic routes are accepted: their token is
/// the route contract itself and transferRemote burns the amount from the caller, so no approval is involved.
interface IWarpRoute {
    struct Quote {
        address token;
        uint256 amount;
    }

    function token() external view returns (address);

    function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) external view returns (Quote[] memory);

    function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) external payable returns (bytes32 messageId);
}

/// @title OysBio Swap Bridge
/// @notice Smart routing for the OysBio bridge, OysBio Chain side: pays any token of OysBio DeFi (or the native coin),
/// swaps it into the bridged token through the pools the caller chose, and sends the whole result through the bridge to
/// the caller's recipient on the other chain, in one transaction. Either everything happens or nothing does.
/// @dev No owner, no upgrade, no fee of its own, nothing kept between calls: after every call this contract holds none
/// of the token paid, none of the bridged token it received, no native coin and no router allowance. The slippage
/// limit, the path and the deadline come from the caller (the page quotes them from the pools and the router first).
contract OysBioSwapBridge is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice OysBio DeFi router.
    IOysBioDexRouter public immutable router;
    /// @notice The wrapped native coin the router swaps the native coin through (WOYS).
    address public immutable wrappedNative;
    /// @notice The warp route; also the ERC-20 contract of the bridged token.
    IWarpRoute public immutable warp;

    /// @notice One swap and bridge transfer.
    /// @param sender who paid
    /// @param tokenIn the token paid, address(0) for the native coin
    /// @param amountIn the amount paid
    /// @param destination the Hyperlane domain of the destination chain
    /// @param recipient the receiving address on the destination chain
    /// @param bridged the amount of the bridged token sent through the bridge
    /// @param messageId the bridge message
    event SwapAndBridge(
        address indexed sender,
        address indexed tokenIn,
        uint256 amountIn,
        uint32 indexed destination,
        bytes32 recipient,
        uint256 bridged,
        bytes32 messageId
    );

    constructor(IOysBioDexRouter router_, IWarpRoute warp_) {
        require(address(router_).code.length > 0 && address(warp_).code.length > 0, "OysBioSwapBridge: not a contract");
        address wrapped = router_.WETH();
        require(wrapped != address(0), "OysBioSwapBridge: router without wrapped coin");
        require(warp_.token() == address(warp_), "OysBioSwapBridge: route is not synthetic");
        router = router_;
        wrappedNative = wrapped;
        warp = warp_;
    }

    /// @notice Swap `amountIn` of `tokenIn` into the bridged token along `path`, then bridge all of it to `recipient`.
    /// @param tokenIn the token paid, or address(0) for the native coin (then `path` starts at the wrapped coin)
    /// @param amountIn the amount paid; for the native coin it is taken from msg.value
    /// @param minBridged the least amount of the bridged token accepted (the caller's slippage limit)
    /// @param path the pools to swap through: token addresses from `tokenIn` (or the wrapped coin) to the bridged token
    /// @param destination the Hyperlane domain of the destination chain (the route must have a router enrolled there)
    /// @param recipient the receiving address on the destination chain, as 32 bytes: an EVM address, upper 12 bytes zero
    /// @param deadline the router deadline (unix seconds)
    /// @return messageId the bridge message
    /// @return bridged the amount of the bridged token sent through the bridge
    /// @dev msg.value pays the native coin swapped (if any) plus the bridge fee the route quotes; anything above that
    /// comes back to the caller in the same transaction.
    function swapAndBridge(
        address tokenIn,
        uint256 amountIn,
        uint256 minBridged,
        address[] calldata path,
        uint32 destination,
        bytes32 recipient,
        uint256 deadline
    ) external payable nonReentrant returns (bytes32 messageId, uint256 bridged) {
        require(amountIn > 0 && minBridged > 0, "OysBioSwapBridge: zero amount");
        require(recipient != bytes32(0), "OysBioSwapBridge: no recipient");
        // every destination of this route is an EVM chain: an address fills the low 20 bytes, the rest is zero (SC10)
        require(uint256(recipient) >> 160 == 0, "OysBioSwapBridge: recipient is not an EVM address");
        uint256 fee;
        (bridged, fee) = _swapIn(tokenIn, amountIn, minBridged, path, deadline);
        messageId = _bridge(destination, recipient, bridged, fee);
        _refund();
        emit SwapAndBridge(msg.sender, tokenIn, amountIn, destination, recipient, bridged, messageId);
    }

    /// @dev Pays `amountIn` of `tokenIn` into the pools along `path` and returns the bridged token received here, and
    /// the native coin of msg.value left for the bridge fee.
    function _swapIn(
        address tokenIn,
        uint256 amountIn,
        uint256 minBridged,
        address[] calldata path,
        uint256 deadline
    ) private returns (uint256 bridged, uint256 fee) {
        uint256 n = path.length;
        require(n >= 2 && path[n - 1] == address(warp), "OysBioSwapBridge: path must end at the bridged token");
        IERC20 bridgedToken = IERC20(address(warp));
        uint256 before = bridgedToken.balanceOf(address(this));
        if (tokenIn == address(0)) {
            require(path[0] == wrappedNative, "OysBioSwapBridge: the native coin swaps from the wrapped coin");
            require(msg.value >= amountIn, "OysBioSwapBridge: value below amount");
            fee = msg.value - amountIn;
            router.swapExactETHForTokensSupportingFeeOnTransferTokens{value: amountIn}(minBridged, path, address(this), deadline);
        } else {
            require(path[0] == tokenIn, "OysBioSwapBridge: path must start at the token paid");
            require(tokenIn != address(warp), "OysBioSwapBridge: send the bridged token through the route itself");
            fee = msg.value;
            IERC20 paid = IERC20(tokenIn);
            uint256 held = paid.balanceOf(address(this));
            paid.safeTransferFrom(msg.sender, address(this), amountIn);
            // what arrived (a token that takes a fee on transfer delivers less than amountIn)
            uint256 received = paid.balanceOf(address(this)) - held;
            paid.forceApprove(address(router), received);
            router.swapExactTokensForTokensSupportingFeeOnTransferTokens(received, minBridged, path, address(this), deadline);
            // nothing stays approved
            paid.forceApprove(address(router), 0);
        }
        bridged = bridgedToken.balanceOf(address(this)) - before;
        require(bridged >= minBridged, "OysBioSwapBridge: below the minimum");
    }

    /// @dev Sends `bridged` through the route. The route must charge nothing in its own token on top of the amount
    /// (this contract holds exactly `bridged`); its native fee must be covered by `fee`.
    function _bridge(uint32 destination, bytes32 recipient, uint256 bridged, uint256 fee) private returns (bytes32) {
        IWarpRoute.Quote[] memory q = warp.quoteTransferRemote(destination, recipient, bridged);
        require(
            q.length == 3 && q[0].token == address(0) && q[1].token == address(warp) && q[1].amount == bridged && q[2].amount == 0,
            "OysBioSwapBridge: route charges a token fee"
        );
        require(fee >= q[0].amount, "OysBioSwapBridge: bridge fee not covered");
        return warp.transferRemote{value: q[0].amount}(destination, recipient, bridged);
    }

    /// @dev Native coin left over (paid above the quoted fee) goes back to the caller.
    function _refund() private {
        uint256 left = address(this).balance;
        if (left > 0) {
            (bool ok, ) = payable(msg.sender).call{value: left}("");
            require(ok, "OysBioSwapBridge: refund failed");
        }
    }

    /// @dev Accepts the native coin only while a swapAndBridge is running, so that a hook refund cannot make a transfer
    /// fail; _refund returns it to that caller. A plain transfer is refused, so a coin sent by mistake is never handed
    /// to the next caller (OYS-276). Tokens sent here by mistake are not recoverable by anyone: there is no owner and
    /// none is added on purpose (SC10; see docs/bridge-mainnet.md, "Coins sent by mistake").
    receive() external payable {
        require(_reentrancyGuardEntered(), "OysBioSwapBridge: no plain transfers");
    }
}
