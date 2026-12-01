// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioStudioToken} from "oysbio/studio/OysBioStudioToken.sol";
import {OysBioStudioNFT} from "oysbio/studio/OysBioStudioNFT.sol";
import {OysBioStudioVesting} from "oysbio/studio/OysBioStudioVesting.sol";
import {Ownable} from "oz54/access/Ownable.sol";
import {ERC20} from "oz54/token/ERC20/ERC20.sol";
import {IERC721Receiver} from "oz54/token/ERC721/IERC721Receiver.sol";

contract PlainToken is ERC20 {
    constructor() ERC20("Plain", "PLN") {
        _mint(msg.sender, 1_000_000 ether);
    }
}

contract NoReceiver {}

contract GoodReceiver is IERC721Receiver {
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }
}

/// OysBio Studio templates (app.oys.bio/create): what a creator can and cannot do with each.
contract StudioTokenTest is Test {
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function test_fixedSupplyMintsEverythingToTheOwnerAndNoMore() public {
        OysBioStudioToken t = new OysBioStudioToken("Kopi", "KOPI", 18, 1_000_000 ether, 1_000_000 ether, owner, "");
        assertEq(t.totalSupply(), 1_000_000 ether);
        assertEq(t.balanceOf(owner), 1_000_000 ether);
        assertEq(t.decimals(), 18);
        assertFalse(t.mintable());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioToken.ExceedsMaxSupply.selector, 1, 0));
        t.mint(owner, 1);
    }

    function test_mintableUpToTheCapByTheOwnerOnly() public {
        OysBioStudioToken t = new OysBioStudioToken("Kopi", "KOPI", 6, 100e6, 150e6, owner, "");
        assertTrue(t.mintable());
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        t.mint(alice, 1);
        vm.prank(owner);
        t.mint(alice, 50e6);
        assertEq(t.totalSupply(), 150e6);
        assertFalse(t.mintable());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioToken.ExceedsMaxSupply.selector, 1, 0));
        t.mint(alice, 1);
    }

    function test_constructorRefusesBadSettings() public {
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioToken.MaxBelowInitial.selector, 10, 9));
        new OysBioStudioToken("A", "A", 18, 10, 9, owner, "");
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioToken.TooManyDecimals.selector, 19));
        new OysBioStudioToken("A", "A", 19, 10, 10, owner, "");
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new OysBioStudioToken("A", "A", 18, 10, 10, address(0), "");
    }

    function test_holdersBurnAndRenouncingEndsMinting() public {
        OysBioStudioToken t = new OysBioStudioToken("Kopi", "KOPI", 18, 100 ether, 200 ether, owner, "");
        vm.prank(owner);
        t.burn(40 ether);
        assertEq(t.totalSupply(), 60 ether);
        vm.prank(owner);
        t.renounceOwnership();
        assertFalse(t.mintable());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        t.mint(owner, 1);
    }

    function test_pictureIsStoredAndOnlyTheOwnerChangesItUntilRenounced() public {
        OysBioStudioToken t = new OysBioStudioToken("Kopi", "KOPI", 18, 1 ether, 1 ether, owner, "data:application/json,{\"image\":\"x\"}");
        assertEq(t.contractURI(), "data:application/json,{\"image\":\"x\"}");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        t.setContractURI("y");
        vm.startPrank(owner);
        t.setContractURI("y");
        t.renounceOwnership();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        t.setContractURI("z");
        vm.stopPrank();
        assertEq(t.contractURI(), "y");
    }

    function test_permitApprovesBySignature() public {
        (address signer, uint256 key) = makeAddrAndKey("signer");
        OysBioStudioToken t = new OysBioStudioToken("Kopi", "KOPI", 18, 100 ether, 100 ether, signer, "");
        bytes32 structHash = keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), signer, alice, 5 ether, 0, block.timestamp + 1));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", t.DOMAIN_SEPARATOR(), structHash)));
        t.permit(signer, alice, 5 ether, block.timestamp + 1, v, r, s);
        assertEq(t.allowance(signer, alice), 5 ether);
    }

    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_supplyNeverPassesTheCap(uint128 initial, uint128 room, uint128[4] memory mints) public {
        uint256 max = uint256(initial) + room;
        OysBioStudioToken t = new OysBioStudioToken("F", "F", 18, initial, max, owner, "");
        for (uint256 i = 0; i < mints.length; i++) {
            vm.prank(owner);
            try t.mint(alice, mints[i]) {} catch {}
            assertLe(t.totalSupply(), max);
        }
    }
}

contract StudioNftTest is Test {
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function test_ownerMintsWithMetadataAndIdsStartAtOne() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, owner, 500, owner, "", "");
        vm.prank(owner);
        uint256 id = n.mint(alice, "ipfs://meta/1.json");
        assertEq(id, 1);
        assertEq(n.ownerOf(1), alice);
        assertEq(n.tokenURI(1), "ipfs://meta/1.json");
        assertEq(n.totalMinted(), 1);
        (address recv, uint256 amount) = n.royaltyInfo(1, 10_000);
        assertEq(recv, owner);
        assertEq(amount, 500);
    }

    function test_onlyTheOwnerMints() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "", "");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        n.mint(alice, "x");
    }

    function test_maxSupplyIsFinalEvenAfterBurns() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 2, address(0), 0, owner, "", "");
        vm.startPrank(owner);
        n.mint(owner, "a");
        n.mint(owner, "b");
        n.burn(1);
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioNFT.SoldOut.selector, 2));
        n.mint(owner, "c");
        vm.stopPrank();
    }

    function test_refusesEmptyUriAndRoyaltyAboveTenPercent() public {
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioNFT.RoyaltyTooHigh.selector, 1001));
        new OysBioStudioNFT("Reef", "REEF", 0, owner, 1001, owner, "", "");
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, owner, 1000, owner, "", "");
        vm.prank(owner);
        vm.expectRevert(OysBioStudioNFT.EmptyUri.selector);
        n.mint(owner, "");
    }

    function test_safeMintChecksContractRecipients() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "", "");
        address bad = address(new NoReceiver());
        address good = address(new GoodReceiver());
        vm.startPrank(owner);
        vm.expectRevert();
        n.mint(bad, "a");
        n.mint(good, "a");
        vm.stopPrank();
        assertEq(n.ownerOf(1), good);
        assertEq(n.totalMinted(), 1);
    }

    function test_interfaces() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "", "");
        assertTrue(n.supportsInterface(0x80ac58cd)); // ERC-721
        assertTrue(n.supportsInterface(0x5b5e139f)); // metadata
        assertTrue(n.supportsInterface(0x2a55205a)); // ERC-2981
        assertTrue(n.supportsInterface(0x49064906)); // ERC-4906
    }

    function test_batchMintsEachWithItsOwnMetadata() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "", "");
        string[] memory uris = new string[](3);
        uris[0] = "a";
        uris[1] = "b";
        uris[2] = "c";
        vm.prank(owner);
        uint256 first = n.mintBatch(alice, uris);
        assertEq(first, 1);
        assertEq(n.totalMinted(), 3);
        assertEq(n.tokenURI(3), "c");
        assertEq(n.balanceOf(alice), 3);
        string[] memory none = new string[](0);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioNFT.BadQuantity.selector, 0));
        n.mintBatch(alice, none);
    }

    function test_115FromAFolderInOneTransaction() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Drop", "DROP", 115, owner, 250, owner, "ipfs://folder/", "ipfs://folder/collection.json");
        vm.prank(owner);
        uint256 first = n.mintMany(alice, 115);
        assertEq(first, 1);
        assertEq(n.balanceOf(alice), 115);
        assertEq(n.tokenURI(1), "ipfs://folder/1.json");
        assertEq(n.tokenURI(115), "ipfs://folder/115.json");
        assertEq(n.contractURI(), "ipfs://folder/collection.json");
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioNFT.SoldOut.selector, 115));
        n.mintMany(alice, 1);
    }

    function test_mintManyNeedsABaseAndAQuantity() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "", "");
        vm.startPrank(owner);
        vm.expectRevert(OysBioStudioNFT.NoBaseUri.selector);
        n.mintMany(alice, 1);
        n.setBaseURI("https://example.org/m/");
        vm.expectRevert(abi.encodeWithSelector(OysBioStudioNFT.BadQuantity.selector, 501));
        n.mintMany(alice, 501);
        n.mintMany(alice, 2);
        vm.stopPrank();
        assertEq(n.tokenURI(2), "https://example.org/m/2.json");
    }

    function test_ownMetadataWinsOverTheFolderAndNeverChanges() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "ipfs://a/", "");
        vm.startPrank(owner);
        n.mint(alice, "data:application/json,{}");
        n.mintMany(alice, 1);
        n.setBaseURI("ipfs://b/");
        vm.stopPrank();
        assertEq(n.tokenURI(1), "data:application/json,{}");
        assertEq(n.tokenURI(2), "ipfs://b/2.json");
    }

    function test_freezeIsFinal() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "ipfs://a/", "c");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        n.freezeMetadata();
        vm.startPrank(owner);
        n.freezeMetadata();
        vm.expectRevert(OysBioStudioNFT.MetadataIsFrozen.selector);
        n.setBaseURI("ipfs://b/");
        vm.expectRevert(OysBioStudioNFT.MetadataIsFrozen.selector);
        n.setContractURI("d");
        vm.stopPrank();
        assertTrue(n.metadataFrozen());
        assertEq(n.baseURI(), "ipfs://a/");
    }

    function test_unmintedTokenHasNoUri() public {
        OysBioStudioNFT n = new OysBioStudioNFT("Reef", "REEF", 0, address(0), 0, owner, "ipfs://a/", "");
        vm.expectRevert();
        n.tokenURI(1);
    }

    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_neverMoreThanMax(uint8 max, uint8 tries) public {
        OysBioStudioNFT n = new OysBioStudioNFT("F", "F", max, address(0), 0, owner, "", "");
        vm.startPrank(owner);
        for (uint256 i = 0; i < tries; i++) {
            try n.mint(owner, "u") {} catch {}
        }
        vm.stopPrank();
        if (max != 0) assertLe(n.totalMinted(), max);
        else assertEq(n.totalMinted(), tries);
    }
}

contract StudioVestingTest is Test {
    address ben = makeAddr("beneficiary");
    address other = makeAddr("other");

    function test_coinLockedAtDeployReleasesLinearlyAfterTheCliff() public {
        uint64 start = uint64(block.timestamp + 10 days);
        OysBioStudioVesting v = new OysBioStudioVesting{value: 1000 ether}(ben, start, 100 days, 20 days);
        assertEq(address(v).balance, 1000 ether);
        vm.warp(start + 19 days);
        assertEq(v.releasable(), 0);
        v.release();
        assertEq(ben.balance, 0);
        vm.warp(start + 50 days);
        assertEq(v.releasable(), 500 ether);
        vm.prank(other);
        v.release(); // anyone may trigger it; the beneficiary is paid
        assertEq(ben.balance, 500 ether);
        vm.warp(start + 100 days);
        v.release();
        assertEq(ben.balance, 1000 ether);
        assertEq(address(v).balance, 0);
    }

    function test_tokensSentLaterFollowTheSameSchedule() public {
        PlainToken t = new PlainToken();
        uint64 start = uint64(block.timestamp);
        OysBioStudioVesting v = new OysBioStudioVesting(ben, start, 40 days, 0);
        t.transfer(address(v), 400 ether);
        vm.warp(start + 10 days);
        v.release(address(t));
        assertEq(t.balanceOf(ben), 100 ether);
    }

    function test_oneDateUnlockWhenDurationIsZero() public {
        uint64 start = uint64(block.timestamp + 30 days);
        OysBioStudioVesting v = new OysBioStudioVesting{value: 5 ether}(ben, start, 0, 0);
        vm.warp(start - 1);
        assertEq(v.releasable(), 0);
        vm.warp(start);
        assertEq(v.releasable(), 5 ether);
    }

    function test_cliffLongerThanDurationIsRefused() public {
        vm.expectRevert();
        new OysBioStudioVesting(ben, uint64(block.timestamp), 10 days, 11 days);
    }

    function test_nobodyElseCanRedirectTheLock() public {
        OysBioStudioVesting v = new OysBioStudioVesting{value: 1 ether}(ben, uint64(block.timestamp), 1 days, 0);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, other));
        v.transferOwnership(other);
    }

    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_neverMoreThanFundedAndMonotonic(uint96 amount, uint32 duration, uint32 cliffPart, uint32 t1, uint32 t2) public {
        vm.assume(amount > 0);
        uint64 dur = uint64(duration);
        uint64 cliff = dur == 0 ? 0 : uint64(cliffPart) % (dur + 1);
        uint64 start = uint64(block.timestamp);
        vm.deal(address(this), amount);
        OysBioStudioVesting v = new OysBioStudioVesting{value: amount}(ben, start, dur, cliff);
        (uint32 a, uint32 b) = t1 <= t2 ? (t1, t2) : (t2, t1);
        uint256 va = v.vestedAmount(start + a);
        uint256 vb = v.vestedAmount(start + b);
        assertLe(va, vb);
        assertLe(vb, amount);
        if (a < cliff) assertEq(va, 0);
    }
}
