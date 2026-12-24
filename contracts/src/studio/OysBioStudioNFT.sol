// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC721} from "oz54/token/ERC721/ERC721.sol";
import {ERC721Burnable} from "oz54/token/ERC721/extensions/ERC721Burnable.sol";
import {ERC2981} from "oz54/token/common/ERC2981.sol";
import {Ownable} from "oz54/access/Ownable.sol";
import {IERC4906} from "oz54/interfaces/IERC4906.sol";
import {IERC165} from "oz54/interfaces/IERC165.sol";
import {Strings} from "oz54/utils/Strings.sol";

/// @title OysBio Studio NFT collection
/// @notice An ERC-721 collection made with OysBio Studio (app.oys.bio/create). The creator is its issuer;
///         OysBio does not review or endorse collections made with this template.
///         Metadata comes one of two ways, and a collection may use both:
///         - per NFT: `mint` / `mintBatch` store each NFT's own metadata URI (a link, or an on-chain
///           `data:` JSON with the picture inside). It never changes after minting.
///         - from a folder: with a base URI (for example `ipfs://<folder>/`) NFT number N reads
///           `<base>N.json`; `mintMany` mints many at once without storing anything per NFT. The base can be
///           changed (to fix a link) until the owner calls `freezeMetadata`, which is final.
/// @dev Token ids start at 1. `maxSupply == 0` means no limit. Default royalty (ERC-2981) is capped at
///      10% and is a request to marketplaces. `contractURI` (ERC-7572) describes the collection itself.
contract OysBioStudioNFT is ERC721, ERC721Burnable, ERC2981, Ownable, IERC4906 {
    uint96 public constant MAX_ROYALTY_BPS = 1000;
    /// @notice The most NFTs one transaction may mint.
    uint256 public constant MAX_PER_TX = 500;

    /// @notice The most NFTs this collection will ever mint (0 = no limit).
    uint256 public immutable maxSupply;
    /// @notice NFTs minted so far (burned ones included); the last token id.
    uint256 public totalMinted;
    /// @notice Once true, the base URI and the collection description can no longer change.
    bool public metadataFrozen;

    string private _base;
    string private _collection;
    mapping(uint256 tokenId => string) private _uris;

    /// @dev ERC-7572: the collection metadata changed.
    event ContractURIUpdated();
    event MetadataFrozen();
    /// @notice the base URI was set or changed; logged even before the first token, when ERC-4906 has no range (OYS-276)
    event BaseURIChanged(string baseURI);

    error RoyaltyTooHigh(uint96 bps);
    error SoldOut(uint256 maxSupply);
    error EmptyUri();
    error NoBaseUri();
    error BadQuantity(uint256 quantity);
    error MetadataIsFrozen();

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 maxSupply_,
        address royaltyReceiver,
        uint96 royaltyBps,
        address owner_,
        string memory baseURI_,
        string memory contractURI_
    ) ERC721(name_, symbol_) Ownable(owner_) {
        if (royaltyBps > MAX_ROYALTY_BPS) revert RoyaltyTooHigh(royaltyBps);
        maxSupply = maxSupply_;
        if (royaltyBps > 0) _setDefaultRoyalty(royaltyReceiver, royaltyBps);
        _base = baseURI_;
        _collection = contractURI_;
    }

    // ---- minting (owner only) ----

    /// @notice Mints the next NFT to `to` with its own metadata `uri`.
    function mint(address to, string calldata uri) external onlyOwner returns (uint256 tokenId) {
        tokenId = _mintWithUri(to, uri);
    }

    /// @notice Mints one NFT per entry of `uris` to `to`, each with its own metadata. Returns the first id.
    function mintBatch(address to, string[] calldata uris) external onlyOwner returns (uint256 firstId) {
        uint256 n = uris.length;
        if (n == 0 || n > MAX_PER_TX) revert BadQuantity(n);
        firstId = totalMinted + 1;
        for (uint256 i = 0; i < n; i++) _mintWithUri(to, uris[i]);
    }

    /// @notice Mints `quantity` NFTs to `to` that read their metadata from the base URI. Returns the first id.
    function mintMany(address to, uint256 quantity) external onlyOwner returns (uint256 firstId) {
        if (bytes(_base).length == 0) revert NoBaseUri();
        if (quantity == 0 || quantity > MAX_PER_TX) revert BadQuantity(quantity);
        firstId = totalMinted + 1;
        for (uint256 i = 0; i < quantity; i++) _safeMint(to, _nextId());
    }

    // ---- metadata (owner only, until frozen) ----

    function setBaseURI(string calldata baseURI_) external onlyOwner {
        if (metadataFrozen) revert MetadataIsFrozen();
        _base = baseURI_;
        emit BaseURIChanged(baseURI_);
        if (totalMinted > 0) emit BatchMetadataUpdate(1, totalMinted);
    }

    function setContractURI(string calldata contractURI_) external onlyOwner {
        if (metadataFrozen) revert MetadataIsFrozen();
        _collection = contractURI_;
        emit ContractURIUpdated();
    }

    /// @notice Makes the base URI and the collection description final. Cannot be undone.
    function freezeMetadata() external onlyOwner {
        metadataFrozen = true;
        emit MetadataFrozen();
    }

    // ---- views ----

    function baseURI() external view returns (string memory) {
        return _base;
    }

    function contractURI() external view returns (string memory) {
        return _collection;
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        string memory own = _uris[tokenId];
        if (bytes(own).length > 0) return own;
        if (bytes(_base).length == 0) return "";
        return string.concat(_base, Strings.toString(tokenId), ".json");
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721, ERC2981, IERC165) returns (bool) {
        return interfaceId == bytes4(0x49064906) || super.supportsInterface(interfaceId);
    }

    // ---- internal ----

    function _nextId() private returns (uint256 tokenId) {
        if (maxSupply != 0 && totalMinted >= maxSupply) revert SoldOut(maxSupply);
        tokenId = ++totalMinted;
    }

    function _mintWithUri(address to, string calldata uri) private returns (uint256 tokenId) {
        if (bytes(uri).length == 0) revert EmptyUri();
        tokenId = _nextId();
        _uris[tokenId] = uri;
        emit MetadataUpdate(tokenId);
        _safeMint(to, tokenId);
    }
}
