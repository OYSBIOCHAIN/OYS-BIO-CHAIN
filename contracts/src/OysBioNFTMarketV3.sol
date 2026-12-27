// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC721} from "oz54/token/ERC721/IERC721.sol";
import {IERC2981} from "oz54/interfaces/IERC2981.sol";
import {IERC165} from "oz54/utils/introspection/IERC165.sol";
import {ReentrancyGuard} from "oz54/utils/ReentrancyGuard.sol";

/// @title OysBio NFT market, version 3
/// @notice Version 3 of the OysBio NFT market (OYS-1172): a purchase names the listing it is for. Every `list` gets a new
///         number, `buy` takes that number, and a listing of an OysBio Names token also keeps the block in which that name
///         was registered (`mintBlock`). A seller who releases a bought name and registers it again for free (the same token
///         ID) while a purchase is waiting therefore cannot serve it: the old listing no longer matches the registration
///         (`Stale`), and a new listing has another number (`ListingChanged`). The buyer keeps the payment in both cases.
///         As in version 2, a guardian can pause at once, while only the admin unpauses; and each listing keeps the market
///         fee and the royalty that applied when it was listed, as ceilings (the royalty ceiling is rounded up to the next
///         0.01% of the price).
///         Fixed-price sales of ERC-721 NFTs for the native coin (app.oys.bio/market). Listing is free and the NFT
///         stays in the seller's wallet until it is sold: the market only needs the seller's approval for that one NFT
///         (`approve(market, tokenId)`; an approval for the whole collection is not accepted) to move it at the moment
///         of a sale. A listing is cancelled by the seller at any time, and it stops working by itself when the NFT
///         leaves the seller's wallet: ERC-721 clears the approval on every transfer, so an old listing cannot come
///         back to life when the NFT returns. To sell again, set the price first (`list`) and approve second.
///         On a sale the price is split three ways: the market fee (at most 5%), the creator royalty the collection
///         asks for through ERC-2981 (honoured up to 10%), and the rest to the seller. A payment that a recipient
///         refuses is kept for that recipient to withdraw, so no recipient can block a sale. The sale only completes when
///         the buyer really owns the NFT afterwards.
/// @dev The admin (a timelock on the mainnet) can set the fee and its recipient and pause new listings and sales;
///      cancelling and withdrawing always work. The admin cannot move NFTs or coins.
contract OysBioNFTMarketV3 is ReentrancyGuard {
    string public constant VERSION = "3.0.0";
    uint16 public constant MAX_FEE_BPS = 500;
    uint16 public constant MAX_ROYALTY_BPS = 1000;
    /// @dev Gas given to each payment; a recipient needing more (or refusing) gets a credit to withdraw instead.
    uint256 public constant PAY_GAS = 100_000;
    /// @dev Gas given to the question "in which block was this name registered?" (OysBio Names answers with one storage
    ///      read). Too little gas reads as "no answer", which never matches a listing that has one: the purchase reverts.
    uint256 private constant ASK_GAS = 30_000;

    struct Listing {
        address seller;
        uint64 expires; // 0 = no end
        uint16 feeBps; // market fee when listed: the most this sale pays, even if the fee rises later
        uint16 royaltyBps; // royalty when listed (rounded up to 0.01%): the most this sale pays the creator
        uint128 price;
        uint64 id; // the number of this listing; a purchase names it
        uint64 registration; // OysBio Names: the block this name was registered in; 0 for every other collection
    }

    mapping(address collection => mapping(uint256 tokenId => Listing)) public listings;
    mapping(address account => uint256) public credits;
    /// @notice The number of the newest listing (the first one is 1).
    uint64 public lastListingId;

    address public admin;
    address public pendingAdmin;
    address public guardian;
    address public feeRecipient;
    uint16 public feeBps;
    bool public paused;

    event Listed(address indexed collection, uint256 indexed tokenId, address indexed seller, uint256 price, uint64 expires, uint64 id);
    event Cancelled(address indexed collection, uint256 indexed tokenId, address indexed seller);
    event Sold(
        address indexed collection, uint256 indexed tokenId, address indexed seller, address buyer, uint256 price, uint256 fee,
        address royaltyReceiver, uint256 royalty
    );
    event Credited(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);
    event FeeChanged(address indexed recipient, uint16 bps);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event AdminProposed(address indexed admin);
    event AdminChanged(address indexed previousAdmin, address indexed newAdmin);
    event GuardianChanged(address indexed previousGuardian, address indexed newGuardian);

    error NotAdmin();
    error IsPaused();
    error BadPrice();
    error BadExpiry();
    error NotOwner();
    error NotApproved();
    error NotListed();
    error WrongPayment();
    error Expired();
    error Stale();
    error ListingChanged();
    error FeeTooHigh();
    error ZeroAddress();
    error NothingToWithdraw();
    error WithdrawFailed();
    error NotDelivered();
    error NotGuardian();

    constructor(address admin_, address feeRecipient_, uint16 feeBps_, address guardian_) {
        if (admin_ == address(0) || feeRecipient_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        admin = admin_;
        feeRecipient = feeRecipient_;
        feeBps = feeBps_;
        guardian = guardian_;
        emit AdminChanged(address(0), admin_);
        emit FeeChanged(feeRecipient_, feeBps_);
        emit GuardianChanged(address(0), guardian_);
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    /// @notice List (or re-price) an NFT you own. It can be bought once this market is approved for that NFT
    ///         (`approve(market, tokenId)`). List first and approve second: the price is then set before anyone can buy.
    /// @return id The number of this listing; a purchase must name it. Every call gives a new one, also a new price.
    function list(address collection, uint256 tokenId, uint256 price, uint64 expires) external returns (uint64 id) {
        if (paused) revert IsPaused();
        if (price == 0 || price > type(uint128).max) revert BadPrice();
        if (expires != 0 && expires <= block.timestamp) revert BadExpiry();
        if (IERC721(collection).ownerOf(tokenId) != msg.sender) revert NotOwner();
        (, uint256 royalty) = _royalty(collection, tokenId, price);
        uint256 royaltyBps = royalty == 0 ? 0 : (royalty * 10_000 + price - 1) / price; // at most MAX_ROYALTY_BPS
        id = ++lastListingId;
        listings[collection][tokenId] =
            Listing(msg.sender, expires, feeBps, uint16(royaltyBps), uint128(price), id, _registration(collection, tokenId));
        emit Listed(collection, tokenId, msg.sender, price, expires, id);
    }

    /// @notice End a listing. The seller can always; the NFT's current owner can clear a listing left by a former owner.
    function cancel(address collection, uint256 tokenId) external {
        Listing memory l = listings[collection][tokenId];
        if (l.seller == address(0)) revert NotListed();
        if (msg.sender != l.seller && IERC721(collection).ownerOf(tokenId) != msg.sender) revert NotOwner();
        delete listings[collection][tokenId];
        emit Cancelled(collection, tokenId, l.seller);
    }

    /// @notice Buy a listed NFT: name its listing (`listings(collection, tokenId).id`) and send exactly its price. The NFT
    ///         goes to you, the price is split as described above. A listing that was replaced since you looked is refused.
    function buy(address collection, uint256 tokenId, uint64 id) external payable nonReentrant {
        if (paused) revert IsPaused();
        Listing memory l = listings[collection][tokenId];
        if (l.seller == address(0)) revert NotListed();
        if (l.id != id) revert ListingChanged();
        if (msg.value != l.price) revert WrongPayment();
        if (l.expires != 0 && block.timestamp >= l.expires) revert Expired();
        IERC721 nft = IERC721(collection);
        if (nft.ownerOf(tokenId) != l.seller) revert Stale();
        // the same token ID can be another registration of an OysBio name (released and registered again, OYS-1172)
        if (_registration(collection, tokenId) != l.registration) revert Stale();
        // only an approval for this one NFT counts: it is cleared by every transfer, an approval for all is not
        if (nft.getApproved(tokenId) != address(this)) revert NotApproved();
        delete listings[collection][tokenId];

        uint256 price = l.price;
        // the fee and royalty of the moment, never more than when the NFT was listed (OYS-271)
        uint256 fee = (price * (feeBps < l.feeBps ? feeBps : l.feeBps)) / 10_000;
        (address royaltyTo, uint256 royalty) = _royalty(collection, tokenId, price);
        uint256 royaltyCap = (price * l.royaltyBps) / 10_000;
        if (royalty > royaltyCap) royalty = royaltyCap;
        if (royaltyTo == l.seller) royalty = 0; // a creator selling their own NFT pays no royalty to themselves
        uint256 toSeller = price - fee - royalty;

        nft.safeTransferFrom(l.seller, msg.sender, tokenId);
        // a collection that reports a transfer without making it must not be paid for
        if (nft.ownerOf(tokenId) != msg.sender) revert NotDelivered();
        emit Sold(collection, tokenId, l.seller, msg.sender, price, fee, royaltyTo, royalty);
        if (fee > 0) _pay(feeRecipient, fee);
        if (royalty > 0) _pay(royaltyTo, royalty);
        _pay(l.seller, toSeller);
    }

    /// @notice Withdraw payments that could not be sent to you directly.
    function withdraw() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        credits[msg.sender] = 0;
        if (!_send(msg.sender, amount, gasleft())) revert WithdrawFailed();
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Whether a listing can be bought right now (listed, not expired, NFT still with the seller, and this
    ///         market approved for that one NFT).
    function isLive(address collection, uint256 tokenId) external view returns (bool) {
        Listing memory l = listings[collection][tokenId];
        if (l.seller == address(0) || paused) return false;
        if (l.expires != 0 && block.timestamp >= l.expires) return false;
        if (_registration(collection, tokenId) != l.registration) return false;
        IERC721 nft = IERC721(collection);
        try nft.ownerOf(tokenId) returns (address owner) {
            if (owner != l.seller) return false;
        } catch {
            return false;
        }
        try nft.getApproved(tokenId) returns (address a) {
            return a == address(this);
        } catch {
            return false;
        }
    }

    // admin

    function setFee(address recipient, uint16 bps) external onlyAdmin {
        if (recipient == address(0)) revert ZeroAddress();
        if (bps > MAX_FEE_BPS) revert FeeTooHigh();
        feeRecipient = recipient;
        feeBps = bps;
        emit FeeChanged(recipient, bps);
    }

    /// @notice Stop new listings and sales at once (guardian or admin, OYS-266); only the admin unpauses.
    function pause() external {
        if (msg.sender != guardian && msg.sender != admin) revert NotGuardian();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyAdmin {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function setGuardian(address g) external onlyAdmin {
        if (g == address(0)) revert ZeroAddress();
        emit GuardianChanged(guardian, g);
        guardian = g;
    }

    /// @notice Two-step admin change: the new admin accepts.
    function proposeAdmin(address a) external onlyAdmin {
        pendingAdmin = a;
        emit AdminProposed(a);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin || msg.sender == address(0)) revert NotAdmin();
        emit AdminChanged(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }

    // internal

    /// @dev `mintBlock(bytes32)` of OysBio Names 1.6.0 and later: the block a name was registered in. 0 when the collection
    ///      does not answer with one word that fits. Nothing the collection returns is copied beyond that word.
    function _registration(address collection, uint256 tokenId) internal view returns (uint64 r) {
        bytes memory ask = abi.encodeWithSignature("mintBlock(bytes32)", bytes32(tokenId));
        assembly ("memory-safe") {
            if staticcall(ASK_GAS, collection, add(ask, 32), mload(ask), 0, 32) {
                if eq(returndatasize(), 32) {
                    let w := mload(0)
                    if iszero(shr(64, w)) { r := w }
                }
            }
        }
    }

    function _royalty(address collection, uint256 tokenId, uint256 price) internal view returns (address to, uint256 amount) {
        try IERC165(collection).supportsInterface(type(IERC2981).interfaceId) returns (bool yes) {
            if (!yes) return (address(0), 0);
        } catch {
            return (address(0), 0);
        }
        try IERC2981(collection).royaltyInfo(tokenId, price) returns (address r, uint256 a) {
            if (r == address(0) || a == 0) return (address(0), 0);
            uint256 cap = (price * MAX_ROYALTY_BPS) / 10_000;
            return (r, a > cap ? cap : a);
        } catch {
            return (address(0), 0);
        }
    }

    function _pay(address to, uint256 amount) internal {
        if (!_send(to, amount, PAY_GAS)) {
            credits[to] += amount;
            emit Credited(to, amount);
        }
    }

    /// @dev Sends coins without copying anything the recipient returns: a recipient that answers with a huge reply
    ///      (a "return bomb") cannot make the caller run out of gas.
    function _send(address to, uint256 amount, uint256 gasLimit) private returns (bool ok) {
        assembly ("memory-safe") {
            ok := call(gasLimit, to, amount, 0, 0, 0, 0)
        }
    }
}
