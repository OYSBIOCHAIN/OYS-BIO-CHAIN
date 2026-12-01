// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "oz54/token/ERC20/ERC20.sol";
import {ERC20Permit} from "oz54/token/ERC20/extensions/ERC20Permit.sol";

/// @title OysBio test asset (TESTNET ONLY)
/// @notice A test stand-in for a well-known coin (tUSDC, tUSDT, tETH, tBNB, tSOL, tBTC) on the OysBio
///         testnet, so the apps can be tried with familiar assets. It is NOT the real coin, is not backed by
///         anything and has no value. Anyone may mint up to `maxMint` per call; the testnet faucet hands
///         some out. It cannot be deployed on OysBio mainnet (chain ID 69797).
contract OysBioTestAsset is ERC20, ERC20Permit {
    uint256 public constant MAINNET_CHAIN_ID = 69797;

    uint8 private immutable _decimals;
    /// @notice The most one mint call may create (in the smallest unit).
    uint256 public immutable maxMint;
    string private _about;

    error MainnetNotAllowed();
    error MintTooLarge(uint256 amount, uint256 maxMint);

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 maxMint_, string memory contractURI_)
        ERC20(name_, symbol_)
        ERC20Permit(name_)
    {
        if (block.chainid == MAINNET_CHAIN_ID) revert MainnetNotAllowed();
        _decimals = decimals_;
        maxMint = maxMint_;
        _about = contractURI_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice ERC-7572 metadata: the test coin's picture and description.
    function contractURI() external view returns (string memory) {
        return _about;
    }

    /// @notice Creates test coins for `to`, at most `maxMint` per call. Testnet only; no value.
    function mint(address to, uint256 amount) external {
        if (amount > maxMint) revert MintTooLarge(amount, maxMint);
        _mint(to, amount);
    }
}
