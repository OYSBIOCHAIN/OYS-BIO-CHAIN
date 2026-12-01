// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";
import {EIP712} from "oz54/utils/cryptography/EIP712.sol";
import {ECDSA} from "oz54/utils/cryptography/ECDSA.sol";
import {IERC1271} from "oz54/interfaces/IERC1271.sol";

/// @notice A synthetic Hyperlane warp route (HypERC20 of Hyperlane 12.3.0): its token is the route itself and
/// transferRemote burns the amount from the caller.
interface IIntentsWarpRoute {
    struct Quote {
        address token;
        uint256 amount;
    }

    function token() external view returns (address);

    function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) external view returns (Quote[] memory);

    function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) external payable returns (bytes32 messageId);
}

/// @title OysBio Intents
/// @notice The settlement ledger of intent-based swaps and transfers on OysBio Chain, after the NEAR Intents verifier
/// (intents.near). Tokens deposited here are credited to an account in this contract's own ledger. An account moves
/// them only with a signed payload (EIP-712, or ERC-1271 for contract accounts): tokens it gives and takes (the
/// token_diff of NEAR Intents), transfers to other accounts, and withdrawals to an address on OysBio Chain or, for
/// a bridged token, to another chain through its Hyperlane route. A batch of payloads settles only if, for every
/// token, what the batch gives equals what it takes: a swap between a user and a solver settles completely or not at
/// all. Anyone may submit a batch; signatures, nonces and deadlines decide what it can do.
/// @dev No owner, no upgrade, no fee. The native coin is token address(0). Every account can also withdraw its own
/// balance directly, without a signature.
contract OysBioIntents is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    address public constant NATIVE = address(0);

    struct Amount {
        address token;
        uint256 amount;
    }

    struct Transfer {
        address to;
        address token;
        uint256 amount;
    }

    /// @dev destination 0: pay `amount` of `token` to `to` on OysBio Chain. Otherwise: send it through the token's
    /// warp route to `remoteRecipient` on the Hyperlane domain `destination` (`to` must be zero).
    struct Withdrawal {
        address token;
        uint256 amount;
        address to;
        uint32 destination;
        bytes32 remoteRecipient;
    }

    struct Payload {
        address signer;
        uint256 nonce;
        uint256 deadline;
        Amount[] give;
        Amount[] take;
        Transfer[] transfers;
        Withdrawal[] withdrawals;
        bytes32 memo;
    }

    struct Signed {
        Payload payload;
        bytes signature;
    }

    bytes32 public constant AMOUNT_TYPEHASH = keccak256("Amount(address token,uint256 amount)");
    bytes32 public constant TRANSFER_TYPEHASH = keccak256("Transfer(address to,address token,uint256 amount)");
    bytes32 public constant WITHDRAWAL_TYPEHASH =
        keccak256("Withdrawal(address token,uint256 amount,address to,uint32 destination,bytes32 remoteRecipient)");
    bytes32 public constant PAYLOAD_TYPEHASH = keccak256(
        "Payload(address signer,uint256 nonce,uint256 deadline,Amount[] give,Amount[] take,Transfer[] transfers,Withdrawal[] withdrawals,bytes32 memo)"
        "Amount(address token,uint256 amount)"
        "Transfer(address to,address token,uint256 amount)"
        "Withdrawal(address token,uint256 amount,address to,uint32 destination,bytes32 remoteRecipient)"
    );

    /// @notice balanceOf[account][token]
    mapping(address => mapping(address => uint256)) public balanceOf;
    /// @notice Used nonces, 256 per word: nonceBitmap[account][nonce >> 8] bit (nonce & 0xff).
    mapping(address => mapping(uint256 => uint256)) public nonceBitmap;

    event Deposited(address indexed account, address indexed token, uint256 amount, address indexed from);
    event Executed(address indexed signer, uint256 nonce, bytes32 indexed digest, bytes32 memo);
    event Diff(address indexed account, address indexed token, int256 amount);
    event Transferred(address indexed from, address indexed to, address indexed token, uint256 amount);
    event Withdrawn(
        address indexed account,
        address indexed token,
        uint256 amount,
        address to,
        uint32 destination,
        bytes32 remoteRecipient,
        bytes32 messageId
    );
    event NonceInvalidated(address indexed account, uint256 word, uint256 mask);

    error Expired();
    error NonceUsed();
    error BadSignature();
    error Unbalanced(address token);
    error ZeroAmount();
    error BadWithdrawal();
    error RouteFee();
    error FeeNotCovered();
    error NativeRefused();
    error TooManyTokens();
    error BadAccount();

    uint256 private constant MAX_TOKENS = 32;

    struct Pending {
        address account;
        Withdrawal w;
    }

    constructor() EIP712("OysBio Intents", "1") {}

    // ------------------------------------------------------------------ deposits and direct withdrawals

    /// @notice Credits `to` with `amount` of `token` (what actually arrives, for a token that takes a transfer fee).
    function deposit(address token, uint256 amount, address to) external nonReentrant {
        if (token == NATIVE) revert NativeRefused();
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert BadAccount();
        IERC20 t = IERC20(token);
        uint256 held = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        uint256 got = t.balanceOf(address(this)) - held;
        if (got == 0) revert ZeroAmount();
        balanceOf[to][token] += got;
        emit Deposited(to, token, got, msg.sender);
    }

    /// @notice Credits `to` with the native coin sent.
    function depositNative(address to) external payable nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        if (to == address(0)) revert BadAccount();
        balanceOf[to][NATIVE] += msg.value;
        emit Deposited(to, NATIVE, msg.value, msg.sender);
    }

    /// @notice Withdraws the caller's own balance, on OysBio Chain or through a bridge, without a signed payload.
    function withdraw(Withdrawal calldata w) external payable nonReentrant {
        if (w.amount == 0) revert ZeroAmount();
        balanceOf[msg.sender][w.token] -= w.amount;
        uint256 left = _payOut(msg.sender, w, msg.value);
        _refund(left);
    }

    /// @notice Marks nonces of the caller as used (cancels payloads signed with them).
    function invalidateNonces(uint256 word, uint256 mask) external {
        nonceBitmap[msg.sender][word] |= mask;
        emit NonceInvalidated(msg.sender, word, mask);
    }

    /// @dev Plain transfers of the native coin would be lost: they are refused. Use depositNative.
    receive() external payable {
        revert NativeRefused();
    }

    // ------------------------------------------------------------------ signed payloads

    /// @notice Settles a batch of signed payloads in order. For every token the batch gives exactly what it takes.
    /// msg.value pays bridge fees of withdrawals to other chains; what is left goes back to the caller.
    function executeIntents(Signed[] calldata batch) external payable nonReentrant {
        uint256 n = batch.length;
        address[] memory tokens = new address[](MAX_TOKENS);
        int256[] memory nets = new int256[](MAX_TOKENS);
        uint256 used;
        uint256 outs;
        for (uint256 i; i < n; i++) outs += batch[i].payload.withdrawals.length;
        Pending[] memory pending = new Pending[](outs);
        uint256 k;

        for (uint256 i; i < n; i++) {
            Payload calldata p = batch[i].payload;
            if (block.timestamp > p.deadline) revert Expired();
            _useNonce(p.signer, p.nonce);
            bytes32 digest = _hashTypedDataV4(_hashPayload(p));
            if (!_validSignature(p.signer, digest, batch[i].signature)) revert BadSignature();

            for (uint256 j; j < p.give.length; j++) {
                Amount calldata a = p.give[j];
                balanceOf[p.signer][a.token] -= a.amount;
                used = _net(tokens, nets, used, a.token, -_signed(a.amount));
                emit Diff(p.signer, a.token, -_signed(a.amount));
            }
            for (uint256 j; j < p.take.length; j++) {
                Amount calldata a = p.take[j];
                balanceOf[p.signer][a.token] += a.amount;
                used = _net(tokens, nets, used, a.token, _signed(a.amount));
                emit Diff(p.signer, a.token, _signed(a.amount));
            }
            for (uint256 j; j < p.transfers.length; j++) {
                Transfer calldata t = p.transfers[j];
                if (t.to == address(0)) revert BadAccount();
                balanceOf[p.signer][t.token] -= t.amount;
                balanceOf[t.to][t.token] += t.amount;
                emit Transferred(p.signer, t.to, t.token, t.amount);
            }
            for (uint256 j; j < p.withdrawals.length; j++) {
                Withdrawal calldata w = p.withdrawals[j];
                if (w.amount == 0) revert ZeroAmount();
                balanceOf[p.signer][w.token] -= w.amount;
                pending[k++] = Pending(p.signer, w);
            }
            emit Executed(p.signer, p.nonce, digest, p.memo);
        }

        // every token the batch gives is taken, and the reverse
        for (uint256 t; t < used; t++) {
            if (nets[t] != 0) revert Unbalanced(tokens[t]);
        }

        // interactions last
        uint256 budget = msg.value;
        for (uint256 i; i < k; i++) budget = _payOut(pending[i].account, pending[i].w, budget);
        _refund(budget);
    }

    /// @notice The EIP-712 digest a signer signs for `p` (for clients and contract accounts).
    function hashPayload(Payload calldata p) external view returns (bytes32) {
        return _hashTypedDataV4(_hashPayload(p));
    }

    /// @notice True when `nonce` of `account` is still unused.
    function isNonceFree(address account, uint256 nonce) external view returns (bool) {
        return nonceBitmap[account][nonce >> 8] & (uint256(1) << (nonce & 0xff)) == 0;
    }

    // ------------------------------------------------------------------ internals

    /// @dev An externally owned account signs with its key (ECDSA, no malleable signatures); a contract account answers
    /// ERC-1271. Written out rather than taken from SignatureChecker, whose current version needs the Cancun MCOPY opcode
    /// (these contracts are built for the paris EVM like the other OysBio contracts).
    function _validSignature(address signer, bytes32 digest, bytes calldata signature) private view returns (bool) {
        if (signer.code.length == 0) {
            (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, signature);
            return err == ECDSA.RecoverError.NoError && recovered == signer;
        }
        (bool ok, bytes memory ret) = signer.staticcall(abi.encodeCall(IERC1271.isValidSignature, (digest, signature)));
        return ok && ret.length >= 32 && abi.decode(ret, (bytes4)) == IERC1271.isValidSignature.selector;
    }

    function _useNonce(address account, uint256 nonce) private {
        uint256 bit = uint256(1) << (nonce & 0xff);
        uint256 word = nonce >> 8;
        uint256 flipped = nonceBitmap[account][word] ^= bit;
        if (flipped & bit == 0) revert NonceUsed();
    }

    function _signed(uint256 v) private pure returns (int256) {
        require(v <= uint256(type(int256).max), "amount too large");
        return int256(v);
    }

    function _net(address[] memory tokens, int256[] memory nets, uint256 used, address token, int256 v)
        private
        pure
        returns (uint256)
    {
        for (uint256 t; t < used; t++) {
            if (tokens[t] == token) {
                nets[t] += v;
                return used;
            }
        }
        if (used == MAX_TOKENS) revert TooManyTokens();
        tokens[used] = token;
        nets[used] = v;
        return used + 1;
    }

    /// @dev Pays a withdrawal and returns what is left of the native fee budget.
    function _payOut(address account, Withdrawal memory w, uint256 budget) private returns (uint256) {
        bytes32 messageId;
        if (w.destination == 0) {
            if (w.to == address(0) || w.remoteRecipient != bytes32(0)) revert BadWithdrawal();
            if (w.token == NATIVE) {
                (bool ok, ) = payable(w.to).call{value: w.amount}("");
                require(ok, "OysBioIntents: native payment failed");
            } else {
                IERC20(w.token).safeTransfer(w.to, w.amount);
            }
        } else {
            if (w.to != address(0) || w.remoteRecipient == bytes32(0) || w.token == NATIVE) revert BadWithdrawal();
            IIntentsWarpRoute route = IIntentsWarpRoute(w.token);
            // only a synthetic warp route can leave for another chain: its token is the route itself
            address routeToken;
            try route.token() returns (address r) {
                routeToken = r;
            } catch {
                revert BadWithdrawal();
            }
            if (routeToken != w.token) revert BadWithdrawal();
            IIntentsWarpRoute.Quote[] memory q = route.quoteTransferRemote(w.destination, w.remoteRecipient, w.amount);
            if (q.length != 3 || q[0].token != address(0) || q[1].token != w.token || q[1].amount != w.amount || q[2].amount != 0) {
                revert RouteFee();
            }
            if (budget < q[0].amount) revert FeeNotCovered();
            budget -= q[0].amount;
            messageId = route.transferRemote{value: q[0].amount}(w.destination, w.remoteRecipient, w.amount);
        }
        emit Withdrawn(account, w.token, w.amount, w.to, w.destination, w.remoteRecipient, messageId);
        return budget;
    }

    function _refund(uint256 left) private {
        if (left > 0) {
            (bool ok, ) = payable(msg.sender).call{value: left}("");
            require(ok, "OysBioIntents: refund failed");
        }
    }

    function _hashAmounts(Amount[] calldata a) private pure returns (bytes32) {
        bytes32[] memory h = new bytes32[](a.length);
        for (uint256 i; i < a.length; i++) h[i] = keccak256(abi.encode(AMOUNT_TYPEHASH, a[i].token, a[i].amount));
        return keccak256(abi.encodePacked(h));
    }

    function _hashTransfers(Transfer[] calldata a) private pure returns (bytes32) {
        bytes32[] memory h = new bytes32[](a.length);
        for (uint256 i; i < a.length; i++) h[i] = keccak256(abi.encode(TRANSFER_TYPEHASH, a[i].to, a[i].token, a[i].amount));
        return keccak256(abi.encodePacked(h));
    }

    function _hashWithdrawals(Withdrawal[] calldata a) private pure returns (bytes32) {
        bytes32[] memory h = new bytes32[](a.length);
        for (uint256 i; i < a.length; i++) {
            h[i] = keccak256(abi.encode(WITHDRAWAL_TYPEHASH, a[i].token, a[i].amount, a[i].to, a[i].destination, a[i].remoteRecipient));
        }
        return keccak256(abi.encodePacked(h));
    }

    function _hashPayload(Payload calldata p) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                PAYLOAD_TYPEHASH,
                p.signer,
                p.nonce,
                p.deadline,
                _hashAmounts(p.give),
                _hashAmounts(p.take),
                _hashTransfers(p.transfers),
                _hashWithdrawals(p.withdrawals),
                p.memo
            )
        );
    }
}
