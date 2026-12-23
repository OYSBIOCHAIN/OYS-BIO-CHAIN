// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

interface IWOYS {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function withdraw(uint256 amount) external;
}

/// @title OysBio WOYS unwrapper
/// @notice WOYS is WETH9 unchanged: `withdraw` pays out with `transfer`, which forwards only 2300 gas, and a Safe
///         (a proxy) needs more than that to accept coins. This helper takes WOYS from the caller (after `approve`),
///         unwraps it here and forwards the coins with a full-gas call, so a Safe can unwrap in two calls
///         (register 9.4, OYS-275). It holds nothing between calls, has no owner and cannot be changed.
contract OysBioWoysUnwrapper {
    string public constant VERSION = "1.0.0";

    IWOYS public immutable woys;
    bool private busy;

    event Unwrapped(address indexed from, address indexed to, uint256 amount);

    error ZeroAddress();
    error NotWoys();
    error Busy();
    error SendFailed();

    constructor(IWOYS woys_) {
        if (address(woys_) == address(0)) revert ZeroAddress();
        woys = woys_;
    }

    /// @notice Coins come only from WOYS.withdraw (2300 gas: nothing but the check runs here).
    receive() external payable {
        if (msg.sender != address(woys)) revert NotWoys();
    }

    /// @notice Unwraps `amount` WOYS of the caller and sends the coins to `to`.
    function unwrap(uint256 amount, address to) public {
        if (to == address(0)) revert ZeroAddress();
        if (busy) revert Busy();
        busy = true;
        // WETH9 transferFrom returns true or reverts
        woys.transferFrom(msg.sender, address(this), amount);
        woys.withdraw(amount);
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert SendFailed();
        busy = false;
        emit Unwrapped(msg.sender, to, amount);
    }

    /// @notice Unwraps `amount` WOYS of the caller and sends the coins back to the caller.
    function unwrap(uint256 amount) external {
        unwrap(amount, msg.sender);
    }
}
