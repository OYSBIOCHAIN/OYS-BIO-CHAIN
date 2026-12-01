// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "oz54/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "oz54/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Permit} from "oz54/token/ERC20/extensions/ERC20Permit.sol";
import {Ownable} from "oz54/access/Ownable.sol";

/// @title OysBio Studio token
/// @notice An ERC-20 token made with OysBio Studio (app.oys.bio/create). The creator is its issuer; OysBio
///         does not review or endorse tokens made with this template.
/// @dev Fixed supply when `maxSupply == initialSupply`. Otherwise the owner may mint until the total supply
///      reaches `maxSupply` (tokens burned free room again, as with OpenZeppelin's ERC20Capped). Holders can
///      burn their own tokens, and ERC-2612 permits allow approvals by signature.
contract OysBioStudioToken is ERC20, ERC20Burnable, ERC20Permit, Ownable {
    /// @notice The most tokens that can exist at once (in the smallest unit).
    uint256 public immutable maxSupply;
    uint8 private immutable _decimals;
    /// @dev ERC-7572 metadata: JSON with the token's picture and description, usually an on-chain data: URI.
    string private _about;

    /// @dev ERC-7572: the token's metadata (picture, description) changed.
    event ContractURIUpdated();

    error MaxBelowInitial(uint256 initialSupply, uint256 maxSupply);
    error TooManyDecimals(uint8 decimals);
    error ExceedsMaxSupply(uint256 requested, uint256 available);

    constructor(
        string memory name_,
        string memory symbol_,
        uint8 decimals_,
        uint256 initialSupply,
        uint256 maxSupply_,
        address owner_,
        string memory contractURI_
    ) ERC20(name_, symbol_) ERC20Permit(name_) Ownable(owner_) {
        if (decimals_ > 18) revert TooManyDecimals(decimals_);
        if (maxSupply_ < initialSupply) revert MaxBelowInitial(initialSupply, maxSupply_);
        maxSupply = maxSupply_;
        _decimals = decimals_;
        _about = contractURI_;
        if (initialSupply > 0) _mint(owner_, initialSupply);
    }

    /// @notice ERC-7572 metadata of the token: its picture (logo) and description.
    function contractURI() external view returns (string memory) {
        return _about;
    }

    /// @notice Changes the picture and description. Owner only; after `renounceOwnership` it is final.
    function setContractURI(string calldata contractURI_) external onlyOwner {
        _about = contractURI_;
        emit ContractURIUpdated();
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice Whether the owner can still create tokens.
    function mintable() external view returns (bool) {
        return totalSupply() < maxSupply && owner() != address(0);
    }

    /// @notice Creates `amount` new tokens for `to`, up to `maxSupply`. Owner only.
    function mint(address to, uint256 amount) external onlyOwner {
        uint256 available = maxSupply - totalSupply();
        if (amount > available) revert ExceedsMaxSupply(amount, available);
        _mint(to, amount);
    }
}
