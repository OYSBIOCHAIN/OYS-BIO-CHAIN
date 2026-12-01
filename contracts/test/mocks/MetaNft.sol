// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC721} from "oz54/token/ERC721/ERC721.sol";
import {Strings} from "oz54/utils/Strings.sol";

// Test collection whose metadata lives outside the chain: tokenURI(id) = base + id + ".json".
// Used to test how wallets and the explorer show NFT pictures stored elsewhere.
contract ItemsWithUri is ERC721 {
    string private base;
    uint256 public next;

    constructor(string memory base_) ERC721("Items with metadata", "ITMU") {
        base = base_;
    }

    function mint(address to) external returns (uint256 id) {
        id = ++next;
        _safeMint(to, id);
    }

    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        return string.concat(base, Strings.toString(id), ".json");
    }
}
