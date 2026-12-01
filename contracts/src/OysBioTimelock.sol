// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {TimelockController} from "oz54/governance/TimelockController.sol";

contract OysBioTimelock is TimelockController {
    constructor(
        uint256 minDelay,
        address[] memory proposers,
        address[] memory cancellers,
        address[] memory executors,
        address admin
    ) TimelockController(minDelay, proposers, executors, admin) {
        for (uint256 i = 0; i < cancellers.length; ++i) {
            _grantRole(CANCELLER_ROLE, cancellers[i]);
        }
    }
}
