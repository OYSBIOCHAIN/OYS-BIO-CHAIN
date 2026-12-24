// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC721} from "oz54/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "oz54/token/ERC721/IERC721Receiver.sol";

interface IOysBioNamesForGuard {
    function mintBlock(bytes32 key) external view returns (uint64);
    function nameOfToken(uint256 tokenId) external pure returns (string memory);
    function expiryOf(string calldata name) external view returns (uint64);
}

interface IOysBioNFTMarketForGuard {
    function buy(address collection, uint256 tokenId) external payable;
}

/// @title OysBio name buy guard
/// @notice OYS-1172: buys an OysBio name listed on the OysBio NFT market (version 2) and hands it to the buyer only when it
///         is still the registration the buyer saw. OysBio Names 1.6.0 records the block of each registration (mintBlock)
///         and refuses to register a name again in the block in which it was burnt; this contract adds the check at the
///         moment of the sale, in the same transaction: after the market has delivered the name to this contract, its
///         mintBlock must equal the one the buyer was shown, and a name sold as permanent must still be permanent.
///         Otherwise the whole purchase reverts and the buyer keeps the payment. So a seller who releases the listed name
///         and registers it again (a new, expiring registration of the same token ID) before the purchase cannot sell the
///         new one in place of the old one, whatever the order of the transactions in the blocks.
/// @dev No owner, no admin, no fee, no pause, nothing kept: the name and the payment only pass through within one call.
///      The market pays the seller, the market fee and any royalty exactly as for a direct purchase. Deployed through the
///      deterministic deployer, so its address follows from this code and the two addresses below.
contract OysBioNameBuyGuard is IERC721Receiver {
    string public constant VERSION = "1.0.0";
    uint64 private constant PERMANENT = type(uint64).max;

    /// @notice The OysBio Names contract (1.6.0 or later: it must have mintBlock).
    address public immutable names;
    /// @notice The OysBio NFT market (version 2) the names are bought on.
    address public immutable market;

    // the token being bought, plus one (0: no purchase under way); also refuses a second purchase inside the first
    uint256 private _buying;

    event GuardedBuy(uint256 indexed tokenId, address indexed buyer, uint64 mintBlock, uint64 expiry, uint256 price);

    error ZeroAddress();
    error Busy();
    error NotExpected();
    error NotDelivered();
    error NameChanged(uint64 mintBlock, uint64 expiry);

    constructor(address names_, address market_) {
        if (names_ == address(0) || market_ == address(0)) revert ZeroAddress();
        names = names_;
        market = market_;
    }

    /// @notice Buy the listed name `tokenId`: send exactly its listed price. `expectMintBlock` is the mintBlock the buyer was
    ///         shown; `expectPermanent` is true when the buyer was shown a permanent (bought) name. The name goes to the
    ///         caller, or the call reverts and nothing is paid.
    function buy(uint256 tokenId, uint64 expectMintBlock, bool expectPermanent) external payable {
        if (_buying != 0) revert Busy();
        if (tokenId == type(uint256).max) revert NotExpected();
        _buying = tokenId + 1;
        IOysBioNFTMarketForGuard(market).buy{value: msg.value}(names, tokenId);
        if (IERC721(names).ownerOf(tokenId) != address(this)) revert NotDelivered();
        IOysBioNamesForGuard n = IOysBioNamesForGuard(names);
        uint64 mb = n.mintBlock(bytes32(tokenId));
        uint64 expiry = n.expiryOf(n.nameOfToken(tokenId));
        if (mb != expectMintBlock || (expectPermanent && expiry != PERMANENT)) revert NameChanged(mb, expiry);
        _buying = 0;
        IERC721(names).safeTransferFrom(address(this), msg.sender, tokenId);
        emit GuardedBuy(tokenId, msg.sender, mb, expiry, msg.value);
    }

    /// @notice Accepts only the name being bought, delivered by the market during buy.
    function onERC721Received(address operator, address, uint256 tokenId, bytes calldata) external view returns (bytes4) {
        if (msg.sender != names || operator != market || _buying == 0 || _buying != tokenId + 1) revert NotExpected();
        return IERC721Receiver.onERC721Received.selector;
    }
}
