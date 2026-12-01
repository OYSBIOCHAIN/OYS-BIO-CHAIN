// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @notice A recipient that, when it receives the coin, makes one call it was armed with (for example a second
/// execute or a refund of the deposit address that is paying it) and records whether that call went through.
contract CallbackRecipient {
    address public target;
    bytes public data;
    bool public called;
    bool public succeeded;
    bytes public lastError;

    function arm(address target_, bytes calldata data_) external {
        target = target_;
        data = data_;
    }

    receive() external payable {
        if (target == address(0) || called) return;
        called = true;
        (bool ok, bytes memory err) = target.call(data);
        succeeded = ok;
        if (!ok) lastError = err;
    }
}
