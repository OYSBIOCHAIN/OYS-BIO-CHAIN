// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {SafeERC20} from "oz54/token/ERC20/utils/SafeERC20.sol";

/// @title OysBio fee vault
/// @notice Holds the gas fees of OysBio Chain. From the fee vault block on, every node credits the whole gas payment of
///         every transaction (gas used times the effective gas price: the base fee and the tip) to this contract's
///         balance, as part of the chain's rules (ChainConfig.OysBioFeeVaultBlock and OysBioFeeVault in the node). That
///         credit is not a call: no code here runs for it, so it cannot fail, be blocked or be refused. Only the owner
///         can take coins out, to any address they choose; the same goes for any token sent here by mistake.
///         Fees of the bridges are not paid here (they are not gas fees on OysBio Chain).
/// @dev No upgrade, no pause, no self-destruct and no way to renounce ownership, so the fees can never be locked
///      for good. The owner changes in two steps: the current owner names the next one, who must accept.
contract OysBioFeeVault {
    using SafeERC20 for IERC20;

    string public constant VERSION = "1.0.0";

    /// @notice The only account that can withdraw.
    address public owner;
    /// @notice The account named by the owner to take over; it becomes owner when it calls acceptOwnership().
    address public pendingOwner;

    /// @notice Coins sent here with a call (gas fees arrive without one and emit nothing).
    event Received(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    event TokenWithdrawn(address indexed token, address indexed to, uint256 amount);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error NotPendingOwner();
    error ZeroAddress();
    error InsufficientBalance(uint256 available, uint256 wanted);
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address owner_) {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice What the vault holds now, in wei of the native coin.
    function balance() external view returns (uint256) {
        return address(this).balance;
    }

    /// @notice Sends `amount` wei of the native coin to `to`.
    function withdraw(address payable to, uint256 amount) external onlyOwner {
        _send(to, amount);
    }

    /// @notice Sends everything the vault holds to `to` and returns the amount.
    function withdrawAll(address payable to) external onlyOwner returns (uint256 amount) {
        amount = address(this).balance;
        _send(to, amount);
    }

    /// @notice Sends `amount` of an ERC-20 token that was sent here to `to`.
    function withdrawToken(IERC20 token, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        emit TokenWithdrawn(address(token), to, amount);
        token.safeTransfer(to, amount);
    }

    /// @notice Names the next owner; nothing changes until they accept. address(0) withdraws a pending offer.
    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    /// @notice The named account takes over as owner.
    function acceptOwnership() external {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    function _send(address payable to, uint256 amount) private {
        if (to == address(0)) revert ZeroAddress();
        uint256 available = address(this).balance;
        if (amount > available) revert InsufficientBalance(available, amount);
        emit Withdrawn(to, amount);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
