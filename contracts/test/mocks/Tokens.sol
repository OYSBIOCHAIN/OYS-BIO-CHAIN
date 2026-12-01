// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "oz54/token/ERC20/ERC20.sol";
import {ERC20Permit} from "oz54/token/ERC20/extensions/ERC20Permit.sol";
import {ERC4626} from "oz54/token/ERC20/extensions/ERC4626.sol";
import {IERC20} from "oz54/token/ERC20/IERC20.sol";
import {ERC721} from "oz54/token/ERC721/ERC721.sol";
import {ERC1155} from "oz54/token/ERC1155/ERC1155.sol";

contract PermitToken is ERC20, ERC20Permit {
    constructor() ERC20("Permit Token", "PRM") ERC20Permit("Permit Token") {
        _mint(msg.sender, 1_000_000 ether);
    }
}

contract SimpleToken is ERC20 {
    constructor(string memory n, string memory s) ERC20(n, s) {
        _mint(msg.sender, 1_000_000 ether);
    }
}

contract Vault4626 is ERC4626 {
    constructor(IERC20 asset_) ERC20("Vault", "vPRM") ERC4626(asset_) {}
}

contract Vault4626Offset is ERC4626 {
    constructor(IERC20 asset_) ERC20("Vault offset", "vPRMo") ERC4626(asset_) {}
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}

contract Items721 is ERC721 {
    uint256 public next;
    constructor() ERC721("Items", "ITM") {}
    function mint(address to) external returns (uint256 id) {
        id = ++next;
        _safeMint(to, id);
    }
}

contract Items1155 is ERC1155 {
    constructor() ERC1155("https://example.invalid/{id}.json") {}
    function mint(address to, uint256 id, uint256 v) external { _mint(to, id, v, ""); }
    function mintBatch(address to, uint256[] memory ids, uint256[] memory vs) external { _mintBatch(to, ids, vs, ""); }
}
