// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {MyToken} from "../src/MyToken.sol";

contract Deploy is Script {
    function run() external returns (MyToken token) {
        uint256 key = vm.envUint("PRIVATE_KEY");
        address owner = vm.addr(key);
        string memory name_ = vm.envOr("TOKEN_NAME", string("My Token"));
        string memory symbol_ = vm.envOr("TOKEN_SYMBOL", string("MTK"));
        uint256 supply = vm.envOr("TOKEN_SUPPLY", uint256(1_000_000)) * 1e18;

        vm.startBroadcast(key);
        token = new MyToken(name_, symbol_, supply, owner);
        vm.stopBroadcast();

        console.log("MyToken deployed at", address(token));
        console.log("Verify: oysbio verify", address(token), "src/MyToken.sol:MyToken");
    }
}
