// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio bridge guard
/// @notice Owner of the pause contracts of a bridge route (Hyperlane PausableIsm and PausableHook), one guard on each chain. Everything that comes
/// in through the route needs its PausableIsm, so one call here stops the route on this chain.
///  - a watcher (the backing monitor, bridge/mainnet/backing-monitor.mjs) and the guardian may pause, at once;
///  - only the guardian (a Safe) may open the route again: a stolen key of the monitor can stop it, never open it;
///  - only the owner (the 48 hour timelock) names watchers, or gives a pause contract to another owner.
/// It holds no coins, and it can neither mint, release nor change the route.
interface IPausableModule {
    function pause() external;
    function unpause() external;
    function paused() external view returns (bool);
    function transferOwnership(address newOwner) external;
}

contract OysBioBridgeGuard {
    string public constant VERSION = "1.0.0";
    address public immutable owner;
    address public immutable guardian;
    mapping(address => bool) public isWatcher;

    event WatcherSet(address indexed watcher, bool allowed);
    event RoutePaused(address indexed module, address indexed by, string reason);
    event RouteOpened(address indexed module);

    constructor(address owner_, address guardian_, address[] memory watchers) {
        require(owner_.code.length > 0 && guardian_.code.length > 0, "guard: owner and guardian are contracts");
        owner = owner_;
        guardian = guardian_;
        for (uint256 i = 0; i < watchers.length; i++) _set(watchers[i], true);
    }

    /// @notice Pauses a module that belongs to this guard; one that is paused already stays so without a failure.
    function pause(IPausableModule module, string calldata reason) external {
        require(msg.sender == guardian || isWatcher[msg.sender], "guard: not a watcher");
        if (module.paused()) return;
        module.pause();
        emit RoutePaused(address(module), msg.sender, reason);
    }

    function unpause(IPausableModule module) external {
        require(msg.sender == guardian, "guard: not the guardian");
        module.unpause();
        emit RouteOpened(address(module));
    }

    function setWatcher(address watcher, bool allowed) external {
        require(msg.sender == owner, "guard: not the owner");
        _set(watcher, allowed);
    }

    function moveModule(IPausableModule module, address newOwner) external {
        require(msg.sender == owner && newOwner.code.length > 0, "guard: not the owner");
        module.transferOwnership(newOwner);
    }

    function _set(address watcher, bool allowed) private {
        require(watcher != address(0), "guard: watcher");
        isWatcher[watcher] = allowed;
        emit WatcherSet(watcher, allowed);
    }
}
