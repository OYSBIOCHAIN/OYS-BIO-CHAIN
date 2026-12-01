// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioNFTMarket} from "oysbio/OysBioNFTMarket.sol";
import {OysBioStudioNFT} from "oysbio/studio/OysBioStudioNFT.sol";
import {ERC721} from "oz54/token/ERC721/ERC721.sol";
import {IERC721Receiver} from "oz54/token/ERC721/IERC721Receiver.sol";
import {IERC2981} from "oz54/interfaces/IERC2981.sol";
import {IERC165} from "oz54/interfaces/IERC165.sol";

/// A collection that asks for a 50% royalty (the market caps it at 10%).
contract GreedyNFT is ERC721, IERC2981 {
    address public creator;

    constructor(address c) ERC721("Greedy", "GRD") {
        creator = c;
    }

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function royaltyInfo(uint256, uint256 price) external view returns (address, uint256) {
        return (creator, price / 2);
    }

    function supportsInterface(bytes4 id) public view override(ERC721, IERC165) returns (bool) {
        return id == type(IERC2981).interfaceId || super.supportsInterface(id);
    }
}

/// A collection whose royaltyInfo reverts: the sale still goes through, without royalty.
contract BrokenRoyaltyNFT is ERC721 {
    constructor() ERC721("Broken", "BRK") {}

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function royaltyInfo(uint256, uint256) external pure returns (address, uint256) {
        revert("no");
    }

    function supportsInterface(bytes4 id) public view override returns (bool) {
        return id == type(IERC2981).interfaceId || super.supportsInterface(id);
    }
}

/// A collection that claims every transfer but never moves anything (a scam a buyer must not pay for).
contract FakeNFT {
    mapping(uint256 => address) public ownerOf;

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    address public approved;

    function getApproved(uint256) external view returns (address) {
        return approved;
    }

    function approve(address op, uint256) external {
        approved = op;
    }

    function safeTransferFrom(address, address, uint256) external {}

    function supportsInterface(bytes4) external pure returns (bool) {
        return false;
    }
}

/// A royalty receiver that answers every payment with a huge reply (a "return bomb").
contract BombReceiver {
    fallback() external payable {
        assembly {
            return(0, 150000)
        }
    }
}

/// A collection whose royalty goes to a BombReceiver.
contract BombRoyaltyNFT is ERC721, IERC2981 {
    address public receiver;

    constructor(address r) ERC721("Bomb", "BMB") {
        receiver = r;
    }

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function royaltyInfo(uint256, uint256 price) external view returns (address, uint256) {
        return (receiver, price / 20);
    }

    function supportsInterface(bytes4 id) public view override(ERC721, IERC165) returns (bool) {
        return id == type(IERC2981).interfaceId || super.supportsInterface(id);
    }
}

/// A seller wallet that refuses coins (its payment becomes a credit).
contract RefusingSeller is IERC721Receiver {
    function approve(OysBioStudioNFT n, address m, uint256 id) external {
        n.approve(m, id);
    }

    function list(OysBioNFTMarket m, address c, uint256 id, uint256 price) external {
        m.list(c, id, price, 0);
    }

    function withdraw(OysBioNFTMarket m) external {
        m.withdraw();
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    bool public open;

    function setOpen(bool o) external {
        open = o;
    }

    receive() external payable {
        require(open, "refused");
    }
}

/// A buyer that tries to buy a second listing while receiving the first NFT.
contract ReentrantBuyer is IERC721Receiver {
    OysBioNFTMarket market;
    address collection;
    uint256 nextId;
    uint256 nextPrice;
    bool public reentered;
    bool public reentryFailed;

    constructor(OysBioNFTMarket m) {
        market = m;
    }

    function buy(address c, uint256 id, uint256 price, uint256 id2, uint256 price2) external payable {
        collection = c;
        nextId = id2;
        nextPrice = price2;
        market.buy{value: price}(c, id);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        if (!reentered) {
            reentered = true;
            try market.buy{value: nextPrice}(collection, nextId) {} catch {
                reentryFailed = true;
            }
        }
        return IERC721Receiver.onERC721Received.selector;
    }

    receive() external payable {}
}

contract NFTMarketTest is Test {
    OysBioNFTMarket market;
    OysBioStudioNFT nft;
    address admin = makeAddr("admin");
    address treasury = makeAddr("treasury");
    address creator = makeAddr("creator");
    address seller = makeAddr("seller");
    address buyer = makeAddr("buyer");
    address other = makeAddr("other");

    function setUp() public {
        market = new OysBioNFTMarket(admin, treasury, 200); // 2%
        nft = new OysBioStudioNFT("Reef", "REEF", 0, creator, 500, creator, "", ""); // 5% royalty to the creator
        vm.startPrank(creator);
        for (uint256 i = 0; i < 5; i++) nft.mint(seller, "data:application/json,{}");
        vm.stopPrank();
        vm.startPrank(seller);
        for (uint256 id = 1; id <= 5; id++) nft.approve(address(market), id);
        vm.stopPrank();
        vm.deal(buyer, 1_000_000 ether);
        vm.deal(other, 1_000 ether);
    }

    function test_listAndBuySplitsThePrice() public {
        vm.prank(seller);
        market.list(address(nft), 1, 100 ether, 0);
        assertTrue(market.isLive(address(nft), 1));
        vm.prank(buyer);
        market.buy{value: 100 ether}(address(nft), 1);
        assertEq(nft.ownerOf(1), buyer);
        assertEq(treasury.balance, 2 ether, "2% fee");
        assertEq(creator.balance, 5 ether, "5% royalty");
        assertEq(seller.balance, 93 ether, "the rest");
        assertEq(address(market).balance, 0, "the market keeps nothing");
        (address s,,) = market.listings(address(nft), 1);
        assertEq(s, address(0), "listing gone");
    }

    function test_listNeedsOwnershipPriceAndFutureExpiry_buyNeedsThePerNftApproval() public {
        vm.prank(other);
        vm.expectRevert(OysBioNFTMarket.NotOwner.selector);
        market.list(address(nft), 1, 1 ether, 0);
        vm.prank(seller);
        vm.expectRevert(OysBioNFTMarket.BadPrice.selector);
        market.list(address(nft), 1, 0, 0);
        vm.prank(seller);
        vm.expectRevert(OysBioNFTMarket.BadExpiry.selector);
        market.list(address(nft), 1, 1 ether, uint64(block.timestamp));
        // listing works without an approval, but the listing cannot be bought until this one NFT is approved
        vm.startPrank(seller);
        nft.approve(address(0), 1);
        market.list(address(nft), 1, 1 ether, 0);
        vm.stopPrank();
        assertFalse(market.isLive(address(nft), 1));
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotApproved.selector);
        market.buy{value: 1 ether}(address(nft), 1);
        // an approval for the whole collection is not accepted
        vm.prank(seller);
        nft.setApprovalForAll(address(market), true);
        assertFalse(market.isLive(address(nft), 1));
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotApproved.selector);
        market.buy{value: 1 ether}(address(nft), 1);
        // the approval of that NFT makes it live
        vm.prank(seller);
        nft.approve(address(market), 1);
        assertTrue(market.isLive(address(nft), 1));
        vm.prank(buyer);
        market.buy{value: 1 ether}(address(nft), 1);
        assertEq(nft.ownerOf(1), buyer);
    }

    /// The old-listing trap: an NFT listed cheaply leaves the seller and later comes back. The old listing must not be
    /// buyable again by itself, and re-listing sets the new price before the approval makes it buyable.
    function test_anOldListingDoesNotComeBackToLife() public {
        vm.startPrank(seller);
        nft.setApprovalForAll(address(market), true); // even with an approval for all in place
        market.list(address(nft), 2, 1 ether, 0); // cheap
        nft.transferFrom(seller, other, 2); // leaves (the per-NFT approval is cleared by the transfer)
        vm.stopPrank();
        vm.prank(other);
        nft.transferFrom(other, seller, 2); // and comes back
        assertFalse(market.isLive(address(nft), 2), "the old listing stays dead");
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotApproved.selector);
        market.buy{value: 1 ether}(address(nft), 2);
        // selling again: price first, approval second
        vm.startPrank(seller);
        market.list(address(nft), 2, 50 ether, 0);
        nft.approve(address(market), 2);
        vm.stopPrank();
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.WrongPayment.selector);
        market.buy{value: 1 ether}(address(nft), 2);
        vm.prank(buyer);
        market.buy{value: 50 ether}(address(nft), 2);
        assertEq(nft.ownerOf(2), buyer);
    }

    function test_buyGuards() public {
        vm.prank(seller);
        market.list(address(nft), 1, 10 ether, uint64(block.timestamp + 1 days));
        vm.startPrank(buyer);
        vm.expectRevert(OysBioNFTMarket.WrongPayment.selector);
        market.buy{value: 9 ether}(address(nft), 1);
        vm.expectRevert(OysBioNFTMarket.WrongPayment.selector);
        market.buy{value: 11 ether}(address(nft), 1);
        vm.expectRevert(OysBioNFTMarket.NotListed.selector);
        market.buy{value: 10 ether}(address(nft), 2);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        assertFalse(market.isLive(address(nft), 1));
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.Expired.selector);
        market.buy{value: 10 ether}(address(nft), 1);
    }

    function test_listingGoesStaleWhenTheNftLeaves() public {
        vm.prank(seller);
        market.list(address(nft), 1, 10 ether, 0);
        vm.prank(seller);
        nft.transferFrom(seller, other, 1);
        assertFalse(market.isLive(address(nft), 1));
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.Stale.selector);
        market.buy{value: 10 ether}(address(nft), 1);
        // the new owner can clear the old listing; a stranger cannot
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotOwner.selector);
        market.cancel(address(nft), 1);
        vm.prank(other);
        market.cancel(address(nft), 1);
    }

    function test_aCollectionThatDoesNotDeliverIsNotPaid() public {
        FakeNFT f = new FakeNFT();
        f.mint(seller, 1);
        vm.startPrank(seller);
        f.approve(address(market), 1);
        market.list(address(f), 1, 10 ether, 0);
        vm.stopPrank();
        uint256 before = buyer.balance;
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotDelivered.selector);
        market.buy{value: 10 ether}(address(f), 1);
        assertEq(buyer.balance, before, "the buyer keeps the coins");
        assertEq(seller.balance, 0);
    }

    function test_aReturnBombDoesNotBlockTheSale() public {
        BombReceiver bomb = new BombReceiver();
        BombRoyaltyNFT b = new BombRoyaltyNFT(address(bomb));
        b.mint(seller, 1);
        vm.startPrank(seller);
        b.approve(address(market), 1);
        market.list(address(b), 1, 100 ether, 0);
        vm.stopPrank();
        vm.prank(buyer);
        market.buy{value: 100 ether, gas: 230_000}(address(b), 1);
        assertEq(b.ownerOf(1), buyer);
        assertEq(address(bomb).balance, 5 ether, "the royalty was paid in full");
        assertEq(seller.balance, 93 ether);
    }

    function test_sellerCancels() public {
        vm.prank(seller);
        market.list(address(nft), 2, 10 ether, 0);
        vm.prank(seller);
        market.cancel(address(nft), 2);
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotListed.selector);
        market.buy{value: 10 ether}(address(nft), 2);
    }

    function test_royaltyIsCappedAtTenPercent() public {
        GreedyNFT g = new GreedyNFT(creator);
        g.mint(seller, 7);
        vm.startPrank(seller);
        g.approve(address(market), 7);
        market.list(address(g), 7, 100 ether, 0);
        vm.stopPrank();
        vm.prank(buyer);
        market.buy{value: 100 ether}(address(g), 7);
        assertEq(creator.balance, 10 ether);
        assertEq(seller.balance, 88 ether);
    }

    function test_brokenRoyaltyDoesNotBlockTheSale() public {
        BrokenRoyaltyNFT b = new BrokenRoyaltyNFT();
        b.mint(seller, 1);
        vm.startPrank(seller);
        b.approve(address(market), 1);
        market.list(address(b), 1, 50 ether, 0);
        vm.stopPrank();
        vm.prank(buyer);
        market.buy{value: 50 ether}(address(b), 1);
        assertEq(seller.balance, 49 ether);
    }

    function test_creatorSellingPaysNoRoyaltyToThemselves() public {
        vm.prank(creator);
        uint256 id = nft.mint(creator, "data:application/json,{}");
        vm.startPrank(creator);
        nft.approve(address(market), id);
        market.list(address(nft), id, 10 ether, 0);
        vm.stopPrank();
        // the sale record says no royalty was paid (the explorer shows it as such)
        vm.expectEmit(true, true, true, true, address(market));
        emit OysBioNFTMarket.Sold(address(nft), id, creator, buyer, 10 ether, 0.2 ether, creator, 0);
        vm.prank(buyer);
        market.buy{value: 10 ether}(address(nft), id);
        assertEq(creator.balance, 9.8 ether);
    }

    function test_refusedPaymentBecomesACredit() public {
        RefusingSeller rs = new RefusingSeller();
        vm.prank(creator);
        uint256 id = nft.mint(address(rs), "data:application/json,{}");
        rs.approve(nft, address(market), id);
        rs.list(market, address(nft), id, 10 ether);
        vm.prank(buyer);
        market.buy{value: 10 ether}(address(nft), id);
        assertEq(nft.ownerOf(id), buyer, "the sale went through");
        assertEq(market.credits(address(rs)), 9.3 ether);
        assertEq(address(market).balance, 9.3 ether);
        rs.setOpen(true);
        rs.withdraw(market);
        assertEq(address(rs).balance, 9.3 ether);
        assertEq(market.credits(address(rs)), 0);
        vm.expectRevert(OysBioNFTMarket.NothingToWithdraw.selector);
        rs.withdraw(market);
    }

    function test_reentrantBuyIsRefused() public {
        ReentrantBuyer rb = new ReentrantBuyer(market);
        vm.deal(address(rb), 100 ether);
        vm.startPrank(seller);
        market.list(address(nft), 1, 10 ether, 0);
        market.list(address(nft), 2, 10 ether, 0);
        vm.stopPrank();
        rb.buy(address(nft), 1, 10 ether, 2, 10 ether);
        assertTrue(rb.reentered());
        assertTrue(rb.reentryFailed(), "the nested buy was refused");
        assertEq(nft.ownerOf(1), address(rb));
        assertEq(nft.ownerOf(2), seller);
    }

    function test_pauseStopsListingAndBuyingButNotCancelOrWithdraw() public {
        vm.prank(seller);
        market.list(address(nft), 1, 10 ether, 0);
        vm.prank(other);
        vm.expectRevert(OysBioNFTMarket.NotAdmin.selector);
        market.setPaused(true);
        vm.prank(admin);
        market.setPaused(true);
        assertFalse(market.isLive(address(nft), 1));
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.IsPaused.selector);
        market.buy{value: 10 ether}(address(nft), 1);
        vm.prank(seller);
        vm.expectRevert(OysBioNFTMarket.IsPaused.selector);
        market.list(address(nft), 2, 10 ether, 0);
        vm.prank(seller);
        market.cancel(address(nft), 1);
    }

    function test_adminLimits() public {
        vm.prank(admin);
        vm.expectRevert(OysBioNFTMarket.FeeTooHigh.selector);
        market.setFee(treasury, 501);
        vm.prank(admin);
        vm.expectRevert(OysBioNFTMarket.ZeroAddress.selector);
        market.setFee(address(0), 100);
        vm.prank(other);
        vm.expectRevert(OysBioNFTMarket.NotAdmin.selector);
        market.setFee(other, 0);
        vm.prank(admin);
        market.setFee(treasury, 500);
        assertEq(market.feeBps(), 500);
        // two-step admin change
        vm.prank(admin);
        market.proposeAdmin(other);
        vm.prank(buyer);
        vm.expectRevert(OysBioNFTMarket.NotAdmin.selector);
        market.acceptAdmin();
        vm.prank(other);
        market.acceptAdmin();
        assertEq(market.admin(), other);
        vm.expectRevert(OysBioNFTMarket.FeeTooHigh.selector);
        new OysBioNFTMarket(admin, treasury, 501);
    }

    function testFuzz_splitAlwaysAddsUpToThePrice(uint96 price, uint16 feeBps) public {
        price = uint96(bound(price, 1, 1_000_000 ether));
        feeBps = uint16(bound(feeBps, 0, 500));
        vm.prank(admin);
        market.setFee(treasury, feeBps);
        vm.prank(seller);
        market.list(address(nft), 3, price, 0);
        uint256 before = buyer.balance;
        vm.prank(buyer);
        market.buy{value: price}(address(nft), 3);
        assertEq(before - buyer.balance, price);
        assertEq(treasury.balance + creator.balance + seller.balance + market.credits(seller), price);
        assertEq(address(market).balance, 0);
    }
}
