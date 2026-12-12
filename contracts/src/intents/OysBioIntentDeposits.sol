// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";
import {Create2} from "oz54/utils/Create2.sol";
import {OysBioIntents} from "./OysBioIntents.sol";

/// @notice OysBio privacy pool entrypoint (Privacy Pools by 0xbow), deposit of the native coin.
interface IShieldEntrypoint {
    function deposit(uint256 precommitment) external payable returns (uint256 commitment);
}

/// @notice OysBio privacy pool, exit without the association set (only the original depositor may call it).
interface IShieldPool {
    struct RagequitProof {
        uint256[2] pA;
        uint256[2][2] pB;
        uint256[2] pC;
        uint256[4] pubSignals;
    }

    function ragequit(RagequitProof memory proof) external;
}

/// @notice What a deposit address does with what it receives, fixed when the quote is made. The deposit address is
/// derived from these terms, so they cannot be changed afterwards.
/// action 0 (PAY): pay `tokenOut` to `to` on OysBio Chain.
/// action 1 (BRIDGE): send `tokenOut` (a bridged token) through its warp route to `remoteRecipient` on `destination`.
/// action 2 (SHIELD): deposit `tokenOut` (the native coin) into the OysBio privacy pool with `precommitment`.
struct DepositTerms {
    address tokenIn;
    uint256 minAmountIn;
    address tokenOut;
    uint256 minAmountOut;
    uint8 action;
    address to;
    uint32 destination;
    bytes32 remoteRecipient;
    uint256 precommitment;
    address refundTo;
    uint256 deadline;
    bytes32 quoteId;
}

/// @title OysBio Intents deposit address
/// @notice One per quote, at an address known before it exists (CREATE2 from its terms): the user, a bridge, or a
/// privacy pool withdrawal sends the coin or token there; the relayer of the factory (the quote service) then executes it
/// with a solver's signed offer, which swaps through OysBio Intents only at or above the quoted minimum and delivers as
/// the terms say, in one transaction. Nobody else may execute: whoever picks the offer could otherwise settle at exactly
/// the minimum and keep the difference to the market (OYS-267). After the deadline anyone may refund what it holds to
/// `refundTo`, so a relayer that does nothing can only delay a deposit, never keep it.
contract IntentDepositAccount is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant PAY = 0;
    uint8 public constant BRIDGE = 1;
    uint8 public constant SHIELD = 2;
    address public constant NATIVE = address(0);
    bytes4 private constant ERC1271_MAGIC = 0x1626ba7e;

    OysBioIntents public immutable verifier;
    IShieldEntrypoint public immutable entrypoint;
    IShieldPool public immutable privacyPool;
    bytes32 public immutable termsHash;
    /// @notice the factory that made this address: the only caller of execute, and it answers only to its relayer
    address public immutable factory;

    /// @dev digest of the payload this account is executing right now (its ERC-1271 signature covers only that)
    bytes32 private pending;
    bool public done;

    event Executed(bytes32 indexed termsHash, address indexed solver, uint256 amountIn, uint256 amountOut);
    event Shielded(bytes32 indexed termsHash, uint256 amount, uint256 commitment);
    event Refunded(bytes32 indexed termsHash, address indexed token, uint256 amount, address to);

    constructor(OysBioIntents verifier_, IShieldEntrypoint entrypoint_, IShieldPool privacyPool_, bytes32 termsHash_) {
        verifier = verifier_;
        entrypoint = entrypoint_;
        privacyPool = privacyPool_;
        termsHash = termsHash_;
        factory = msg.sender;
    }

    /// @dev deposits in the native coin, and the native payout before it is shielded
    receive() external payable {}

    modifier withTerms(DepositTerms calldata t) {
        require(keccak256(abi.encode(t)) == termsHash, "IntentDeposit: not the terms of this address");
        _;
    }

    /// @notice Settles the deposit: the solver's offer must give `tokenOut` for `tokenIn` held here, at or above
    /// `minAmountOut`. The offer may take less than is held (at least `minAmountIn`): a coin or token sent here just before
    /// cannot void every offer (OYS-274); what the offer does not take stays here for refund() to `refundTo`. When
    /// `tokenIn` equals `tokenOut` no swap is needed and `solver` is ignored. msg.value may pay a bridge fee; what is not
    /// needed goes back to the caller. Only through the factory, by its relayer.
    function execute(DepositTerms calldata t, OysBioIntents.Signed calldata solver) external payable nonReentrant withTerms(t) {
        require(msg.sender == factory, "IntentDeposit: only through the factory");
        require(!done, "IntentDeposit: already executed");
        require(block.timestamp <= t.deadline, "IntentDeposit: expired");
        _checkTerms(t);

        // the coin sent along pays fees; anything else held belongs to the user
        uint256 stray = t.tokenIn == NATIVE ? 0 : address(this).balance - msg.value;
        uint256 amountIn = t.tokenIn == NATIVE ? address(this).balance - msg.value : IERC20(t.tokenIn).balanceOf(address(this));
        require(amountIn > 0 && amountIn >= t.minAmountIn, "IntentDeposit: deposit below the minimum");

        if (t.tokenIn == NATIVE) {
            verifier.depositNative{value: amountIn}(address(this));
        } else {
            IERC20(t.tokenIn).forceApprove(address(verifier), amountIn);
            verifier.deposit(t.tokenIn, amountIn, address(this));
        }
        uint256 credited = verifier.balanceOf(address(this), t.tokenIn);

        OysBioIntents.Payload memory p;
        p.signer = address(this);
        p.nonce = uint256(termsHash);
        p.deadline = t.deadline;
        p.memo = t.quoteId;
        uint256 amountOut;
        OysBioIntents.Signed[] memory batch;
        if (t.tokenIn == t.tokenOut) {
            amountOut = credited;
            require(amountOut >= t.minAmountOut, "IntentDeposit: below the minimum out");
            batch = new OysBioIntents.Signed[](1);
        } else {
            OysBioIntents.Payload calldata s = solver.payload;
            require(
                s.give.length == 1 && s.take.length == 1 && s.transfers.length == 0 && s.withdrawals.length == 0,
                "IntentDeposit: offer must give one token and take one"
            );
            require(s.give[0].token == t.tokenOut && s.take[0].token == t.tokenIn, "IntentDeposit: offer for other tokens");
            uint256 taken = s.take[0].amount;
            require(taken <= credited && taken >= t.minAmountIn && taken > 0, "IntentDeposit: offer for another amount");
            credited = taken;
            amountOut = s.give[0].amount;
            require(amountOut >= t.minAmountOut, "IntentDeposit: below the minimum out");
            p.give = new OysBioIntents.Amount[](1);
            p.give[0] = OysBioIntents.Amount(t.tokenIn, credited);
            p.take = new OysBioIntents.Amount[](1);
            p.take[0] = OysBioIntents.Amount(t.tokenOut, amountOut);
            batch = new OysBioIntents.Signed[](2);
            batch[1] = solver;
        }
        p.withdrawals = new OysBioIntents.Withdrawal[](1);
        if (t.action == PAY) p.withdrawals[0] = OysBioIntents.Withdrawal(t.tokenOut, amountOut, t.to, 0, bytes32(0));
        else if (t.action == BRIDGE) p.withdrawals[0] = OysBioIntents.Withdrawal(t.tokenOut, amountOut, address(0), t.destination, t.remoteRecipient);
        else p.withdrawals[0] = OysBioIntents.Withdrawal(t.tokenOut, amountOut, address(this), 0, bytes32(0));
        batch[0] = OysBioIntents.Signed(p, "");

        pending = verifier.hashPayload(p);
        verifier.executeIntents{value: msg.value}(batch);
        pending = bytes32(0);
        done = true;

        if (t.action == SHIELD) {
            uint256 commitment = entrypoint.deposit{value: amountOut}(t.precommitment);
            emit Shielded(termsHash, amountOut, commitment);
        }
        // what is left of the fee budget goes back to the caller; a stray coin stays for refund()
        uint256 back = address(this).balance - stray;
        if (back > 0) {
            (bool ok, ) = payable(msg.sender).call{value: back}("");
            require(ok, "IntentDeposit: fee refund failed");
        }
        emit Executed(termsHash, batch.length > 1 ? solver.payload.signer : address(0), credited, amountOut);
    }

    /// @notice After the deadline, or after execution for anything sent here since, returns everything this address
    /// holds (and anything credited to it in OysBio Intents) to `refundTo`.
    function refund(DepositTerms calldata t) external nonReentrant withTerms(t) {
        require(done || block.timestamp > t.deadline, "IntentDeposit: not refundable before the deadline");
        _ledgerOut(t.tokenIn, t.refundTo);
        if (t.tokenOut != t.tokenIn) _ledgerOut(t.tokenOut, t.refundTo);
        _send(t.tokenIn, t.refundTo);
        if (t.tokenOut != t.tokenIn) _send(t.tokenOut, t.refundTo);
        if (t.tokenIn != NATIVE && t.tokenOut != NATIVE) _send(NATIVE, t.refundTo);
    }

    /// @notice For a shield deposit that the privacy pool's association set does not take: this address is the
    /// depositor, so it exits the pool with the owner's ragequit proof and sends the coin to `refundTo`.
    function ragequit(DepositTerms calldata t, IShieldPool.RagequitProof calldata proof) external nonReentrant withTerms(t) {
        require(t.action == SHIELD && done, "IntentDeposit: nothing shielded here");
        uint256 before = address(this).balance;
        privacyPool.ragequit(proof);
        uint256 got = address(this).balance - before;
        (bool ok, ) = payable(t.refundTo).call{value: got}("");
        require(ok, "IntentDeposit: ragequit payment failed");
        emit Refunded(termsHash, NATIVE, got, t.refundTo);
    }

    /// @notice ERC-1271: valid only for the payload this address is executing at that moment.
    function isValidSignature(bytes32 hash, bytes calldata) external view returns (bytes4) {
        return pending != bytes32(0) && hash == pending ? ERC1271_MAGIC : bytes4(0xffffffff);
    }

    function _checkTerms(DepositTerms calldata t) private view {
        require(t.refundTo != address(0), "IntentDeposit: no refund address");
        if (t.action == PAY) {
            require(t.to != address(0) && t.destination == 0, "IntentDeposit: bad payout");
        } else if (t.action == BRIDGE) {
            require(t.destination != 0 && t.remoteRecipient != bytes32(0) && t.tokenOut != NATIVE, "IntentDeposit: bad bridge");
        } else if (t.action == SHIELD) {
            require(t.tokenOut == NATIVE && t.precommitment != 0 && address(entrypoint) != address(0), "IntentDeposit: bad shield");
        } else {
            revert("IntentDeposit: unknown action");
        }
    }

    function _ledgerOut(address token, address to) private {
        uint256 b = verifier.balanceOf(address(this), token);
        if (b > 0) verifier.withdraw(OysBioIntents.Withdrawal(token, b, to, 0, bytes32(0)));
    }

    function _send(address token, address to) private {
        if (token == NATIVE) {
            uint256 b = address(this).balance;
            if (b == 0) return;
            (bool ok, ) = payable(to).call{value: b}("");
            require(ok, "IntentDeposit: refund failed");
            emit Refunded(termsHash, NATIVE, b, to);
        } else {
            uint256 b = IERC20(token).balanceOf(address(this));
            if (b == 0) return;
            IERC20(token).safeTransfer(to, b);
            emit Refunded(termsHash, token, b, to);
        }
    }
}

/// @title OysBio Intents deposit addresses
/// @notice Computes the deposit address of a quote before it exists, deploys it when funds arrive, and executes or
/// refunds it. Holds nothing and has no owner. Only `relayer`, fixed here, may execute; refunds are open to anyone. A new
/// relayer key means a new factory: quotes live for minutes, and earlier addresses stay refundable.
contract OysBioIntentDeposits {
    OysBioIntents public immutable verifier;
    IShieldEntrypoint public immutable entrypoint;
    IShieldPool public immutable privacyPool;
    /// @notice the key of the quote service, the only one that may execute deposit addresses (never change where they pay)
    address public immutable relayer;

    event AccountDeployed(address indexed account, bytes32 indexed termsHash);

    constructor(OysBioIntents verifier_, IShieldEntrypoint entrypoint_, IShieldPool privacyPool_, address relayer_) {
        require(address(verifier_).code.length > 0, "OysBioIntentDeposits: verifier is not a contract");
        require(relayer_ != address(0), "OysBioIntentDeposits: no relayer");
        verifier = verifier_;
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

    function deploy(DepositTerms calldata t) public returns (IntentDepositAccount account) {
        bytes32 h = termsHashOf(t);
        address account_ = Create2.computeAddress(h, keccak256(_initCode(h)));
        if (account_.code.length == 0) {
            Create2.deploy(0, h, _initCode(h));
            emit AccountDeployed(account_, h);
        }
        return IntentDepositAccount(payable(account_));
    }

    function execute(DepositTerms calldata t, OysBioIntents.Signed calldata solver) external payable returns (address) {
        require(msg.sender == relayer, "OysBioIntentDeposits: only the relayer");
        IntentDepositAccount account = deploy(t);
        account.execute{value: msg.value}(t, solver);
        // the account returned what was left of msg.value to this factory: pass it on
        uint256 back = address(this).balance;
        if (back > 0) {
            (bool ok, ) = payable(msg.sender).call{value: back}("");
            require(ok, "OysBioIntentDeposits: fee refund failed");
        }
        return address(account);
    }

    /// @notice Open to anyone after the deadline (or after execution): it only ever pays `refundTo`.
    function refund(DepositTerms calldata t) external returns (address) {
        IntentDepositAccount account = deploy(t);
        account.refund(t);
        return address(account);
    }

    receive() external payable {}

    function _initCode(bytes32 h) private view returns (bytes memory) {
        return abi.encodePacked(type(IntentDepositAccount).creationCode, abi.encode(verifier, entrypoint, privacyPool, h));
    }
}
