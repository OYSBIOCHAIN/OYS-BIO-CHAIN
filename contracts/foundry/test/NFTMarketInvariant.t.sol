// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioNFTMarket} from "oysbio/OysBioNFTMarket.sol";
import {OysBioStudioNFT} from "oysbio/studio/OysBioStudioNFT.sol";

/// A wallet that refuses coins until it opens (its sale proceeds become credits).
contract Picky {
    bool public open;

    function setOpen(bool o) external {
        open = o;
    }

    function call(address to, bytes calldata data, uint256 value) external returns (bool ok) {
        (ok,) = to.call{value: value}(data);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    receive() external payable {
        require(open, "closed");
    }
}

/// Random lists, buys, cancels, transfers and withdrawals by five accounts (two of them refuse coins at times).
contract MarketHandler is Test {
    OysBioNFTMarket public market;
    OysBioStudioNFT public nft;
    address[] public actors;
    uint256 public constant N = 12;
    uint256 public sold;

    constructor(OysBioNFTMarket m, OysBioStudioNFT n, address[] memory a) {
        market = m;
        nft = n;
        actors = a;
    }

    function _actor(uint256 s) internal view returns (address) {
        return actors[s % actors.length];
    }

    function list(uint256 who, uint256 id, uint96 price) external {
        id = (id % N) + 1;
        address owner = nft.ownerOf(id);
        price = uint96(bound(price, 1, 50 ether));
        vm.startPrank(owner);
        try market.list(address(nft), id, price, 0) {} catch {}
        nft.approve(address(market), id);
        vm.stopPrank();
        who;
    }

    function buy(uint256 who, uint256 id) external {
        id = (id % N) + 1;
        address b = _actor(who);
        (address seller, uint128 price,) = market.listings(address(nft), id);
        if (seller == address(0) || seller == b) return;
        vm.deal(b, b.balance + price);
        vm.prank(b);
        try market.buy{value: price}(address(nft), id) {
            sold++;
        } catch {}
    }

    function cancel(uint256 who, uint256 id) external {
        id = (id % N) + 1;
        vm.prank(_actor(who));
        try market.cancel(address(nft), id) {} catch {}
    }

    function moveAway(uint256 who, uint256 id) external {
        id = (id % N) + 1;
        address owner = nft.ownerOf(id);
        vm.prank(owner);
        nft.transferFrom(owner, _actor(who), id);
    }

    function toggle(uint256 who) external {
        address a = _actor(who);
        if (a.code.length > 0) Picky(payable(a)).setOpen(!Picky(payable(a)).open());
    }

    function withdraw(uint256 who) external {
        vm.prank(_actor(who));
        try market.withdraw() {} catch {}
    }

    function totalCredits() external view returns (uint256 t) {
        for (uint256 i; i < actors.length; i++) t += market.credits(actors[i]);
        t += market.credits(market.feeRecipient());
    }
}

contract NFTMarketInvariantTest is Test {
    OysBioNFTMarket market;
    OysBioStudioNFT nft;
    MarketHandler handler;
    address[] actors;

    function setUp() public {
        address creator = makeAddr("creator");
        market = new OysBioNFTMarket(makeAddr("admin"), makeAddr("treasury"), 250);
        nft = new OysBioStudioNFT("Reef", "REEF", 0, creator, 700, creator, "", "");
        actors.push(makeAddr("a"));
        actors.push(makeAddr("b"));
        actors.push(address(new Picky()));
        actors.push(address(new Picky()));
        actors.push(creator);
        vm.startPrank(creator);
        for (uint256 i = 0; i < 12; i++) nft.mint(actors[i % actors.length], "data:application/json,{}");
        vm.stopPrank();
        handler = new MarketHandler(market, nft, actors);
        targetContract(address(handler));
    }

    /// The random actions really trade: list then buy through the handler, including a seller that refuses coins.
    function test_handlerTrades() public {
        handler.list(0, 2, 3 ether); // NFT 3 belongs to a Picky wallet (refuses coins): its proceeds become a credit
        handler.buy(0, 2);
        assertEq(handler.sold(), 1);
        assertGt(market.credits(actors[2]), 0);
        assertEq(address(market).balance, handler.totalCredits());
        handler.toggle(2);
        handler.withdraw(2);
        assertEq(market.credits(actors[2]), 0);
        assertEq(address(market).balance, 0);
    }

    /// The market never keeps coins of its own: what it holds is exactly what it owes as credits.
    function invariant_balanceEqualsCredits() public view {
        assertEq(address(market).balance, handler.totalCredits());
    }

    /// Every NFT is always owned by one of the accounts (never by the market, never lost).
    function invariant_nftsStayWithPeople() public view {
        for (uint256 id = 1; id <= 12; id++) {
            address o = nft.ownerOf(id);
            assertTrue(o != address(market));
            bool known;
            for (uint256 i; i < actors.length; i++) if (actors[i] == o) known = true;
            assertTrue(known);
        }
    }

    /// A live listing always belongs to the NFT's current owner.
    function invariant_liveListingsAreTheOwners() public view {
        for (uint256 id = 1; id <= 12; id++) {
            (address seller,,) = market.listings(address(nft), id);
            if (seller != address(0) && market.isLive(address(nft), id)) assertEq(nft.ownerOf(id), seller);
        }
    }
}
