// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract OysBioMultiSender is ReentrancyGuard {
    using SafeERC20 for IERC20;

    string public constant VERSION = "1.0.0";

    address public constant NATIVE = address(0);

    event Dispersed(
        bytes32 indexed batchId, address indexed sender, address indexed recipient, address token, uint256 amount
    );

    event BatchDispersed(
        bytes32 indexed batchId, address indexed sender, address indexed token, uint256 recipients, uint256 total
    );

    error NoRecipients();
    error LengthMismatch(uint256 recipients, uint256 amounts);
    error InvalidRecipient(uint256 index, address recipient);
    error ZeroAmount(uint256 index);
    error ValueMismatch(uint256 required, uint256 sent);
    error NativeTransferFailed(uint256 index, address recipient);
    error InvalidToken(address token);
    error InsufficientBalance(uint256 required, uint256 available);
    error InsufficientAllowance(uint256 required, uint256 available);

    function disperseNativeEqual(bytes32 batchId, address[] calldata recipients, uint256 amount)
        external
        payable
        nonReentrant
    {
        uint256 n = recipients.length;
        if (n == 0) revert NoRecipients();
        if (amount == 0) revert ZeroAmount(0);
        uint256 total = amount * n;
        if (msg.value != total) revert ValueMismatch(total, msg.value);
        for (uint256 i; i < n;) {
            _sendNative(batchId, i, recipients[i], amount);
            unchecked {
                ++i;
            }
        }
        emit BatchDispersed(batchId, msg.sender, NATIVE, n, total);
    }

    function disperseNativeVariable(bytes32 batchId, address[] calldata recipients, uint256[] calldata amounts)
        external
        payable
        nonReentrant
    {
        uint256 total = _checkedTotal(recipients.length, amounts);
        if (msg.value != total) revert ValueMismatch(total, msg.value);
        uint256 n = recipients.length;
        for (uint256 i; i < n;) {
            _sendNative(batchId, i, recipients[i], amounts[i]);
            unchecked {
                ++i;
            }
        }
        emit BatchDispersed(batchId, msg.sender, NATIVE, n, total);
    }

    function disperseTokenEqual(bytes32 batchId, IERC20 token, address[] calldata recipients, uint256 amount)
        external
        nonReentrant
    {
        uint256 n = recipients.length;
        if (n == 0) revert NoRecipients();
        if (amount == 0) revert ZeroAmount(0);
        uint256 total = amount * n;
        _checkToken(token, total);
        for (uint256 i; i < n;) {
            _sendToken(batchId, token, i, recipients[i], amount);
            unchecked {
                ++i;
            }
        }
        emit BatchDispersed(batchId, msg.sender, address(token), n, total);
    }

    function disperseTokenVariable(
        bytes32 batchId,
        IERC20 token,
        address[] calldata recipients,
        uint256[] calldata amounts
    ) external nonReentrant {
        uint256 total = _checkedTotal(recipients.length, amounts);
        _checkToken(token, total);
        uint256 n = recipients.length;
        for (uint256 i; i < n;) {
            _sendToken(batchId, token, i, recipients[i], amounts[i]);
            unchecked {
                ++i;
            }
        }
        emit BatchDispersed(batchId, msg.sender, address(token), n, total);
    }

    function _checkedTotal(uint256 n, uint256[] calldata amounts) private pure returns (uint256 total) {
        if (n == 0) revert NoRecipients();
        if (amounts.length != n) revert LengthMismatch(n, amounts.length);
        for (uint256 i; i < n;) {
            uint256 a = amounts[i];
            if (a == 0) revert ZeroAmount(i);
            total += a;
            unchecked {
                ++i;
            }
        }
    }

    function _checkToken(IERC20 token, uint256 total) private view {
        if (address(token) == address(0) || address(token).code.length == 0) revert InvalidToken(address(token));
        uint256 balance = token.balanceOf(msg.sender);
        if (balance < total) revert InsufficientBalance(total, balance);
        uint256 allowance = token.allowance(msg.sender, address(this));
        if (allowance < total) revert InsufficientAllowance(total, allowance);
    }

    function _checkRecipient(uint256 index, address recipient) private view {
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient(index, recipient);
    }

    function _sendNative(bytes32 batchId, uint256 index, address recipient, uint256 amount) private {
        _checkRecipient(index, recipient);
        bool ok;
        assembly ("memory-safe") {
            ok := call(gas(), recipient, amount, 0, 0, 0, 0)
        }
        if (!ok) revert NativeTransferFailed(index, recipient);
        emit Dispersed(batchId, msg.sender, recipient, NATIVE, amount);
    }

    function _sendToken(bytes32 batchId, IERC20 token, uint256 index, address recipient, uint256 amount) private {
        _checkRecipient(index, recipient);
        token.safeTransferFrom(msg.sender, recipient, amount);
        emit Dispersed(batchId, msg.sender, recipient, address(token), amount);
    }
}
