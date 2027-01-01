// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

/// @dev What is used of OysBioRelease.
interface IMiningRelease {
    function loaded() external view returns (bool);
    function listingAt() external view returns (uint64);
    function positionsOf(address account) external view returns (uint256[] memory);
    function availableOf(uint256 id) external view returns (uint256);
    function requestExit(uint256 id, uint256 amount, uint256 ask) external returns (uint256);
    function owed(address account) external view returns (uint256);
    function withdrawOwed(address payable to) external;
}

/// @title OysBio mining supply
/// @notice Holds the mining allocation inside the release contract and brings its released part to the mining pool. The coins wait
/// in the exit queue like those of everybody who did not buy, after the buyers of the sale. When nobody waits they arrive at once;
/// when many buyers leave, the mining pool is refilled later.
///  - Anybody can call `refill`: it asks for what is released and sends on what has arrived. The caller chooses nothing.
///  - The admin, the 48-hour timelock, can only name the mining pool, for the day when mining moves to a new contract. There is
///    no other way out for the coins, and requests are never offered for sale.
contract OysBioMiningSupply is ReentrancyGuard {
    string public constant VERSION = "1.0.0";
    uint256 public constant MIN_REQUEST = 10 ether; // the least OysBioRelease takes, except to empty a position

    address public immutable admin;
    address public pool;
    IMiningRelease public release; // set once
    uint256 public position;
    uint256 public delivered;

    event Connected(address release, uint256 position);
    event PoolChanged(address pool);
    event Requested(uint256 amount);
    event Delivered(address indexed pool, uint256 amount);

    error ZeroAddress();
    error NotAContract(address pool);
    error NotAdmin(address caller);
    error BadConfig(string what);
    error NothingToDo();
    error TransferFailed();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin(msg.sender);
        _;
    }

    constructor(address admin_, address pool_) {
        if (admin_ == address(0)) revert ZeroAddress();
        admin = admin_;
        _setPool(pool_);
    }

    /// @dev Exits of the release contract arrive here with little gas, so nothing is done with them yet.
    receive() external payable {}

    /// @notice Names the release contract, once. It must hold exactly one allocation of this contract.
    function connect(address release_) external onlyAdmin {
        if (address(release) != address(0)) revert BadConfig("connected");
        IMiningRelease r = IMiningRelease(release_);
        uint256[] memory ids = r.positionsOf(address(this));
        if (!r.loaded() || ids.length != 1) revert BadConfig("release");
        (release, position) = (r, ids[0]);
        emit Connected(release_, ids[0]);
    }

    function setPool(address pool_) external onlyAdmin {
        _setPool(pool_);
    }

    /// @notice Asks for the released coins and sends everything that has arrived to the mining pool.
    function refill() external nonReentrant returns (uint256 asked, uint256 sent) {
        IMiningRelease r = release;
        if (address(r) != address(0) && r.listingAt() != 0 && block.timestamp >= r.listingAt()) {
            uint256 can = r.availableOf(position);
            if (can >= MIN_REQUEST) {
                asked = can;
                r.requestExit(position, can, 0);
                emit Requested(can);
            }
            if (r.owed(address(this)) != 0) r.withdrawOwed(payable(address(this)));
        }
        sent = address(this).balance;
        if (asked == 0 && sent == 0) revert NothingToDo();
        if (sent != 0) {
            delivered += sent;
            emit Delivered(pool, sent);
            (bool ok,) = pool.call{value: sent}("");
            if (!ok) revert TransferFailed();
        }
    }

    function _setPool(address pool_) private {
        if (pool_.code.length == 0) revert NotAContract(pool_);
        pool = pool_;
        emit PoolChanged(pool_);
    }
}
