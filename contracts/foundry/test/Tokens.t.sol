// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "oz54/token/ERC20/ERC20.sol";
import {ERC20Permit} from "oz54/token/ERC20/extensions/ERC20Permit.sol";
import {ERC721} from "oz54/token/ERC721/ERC721.sol";
import {IERC721Receiver} from "oz54/token/ERC721/IERC721Receiver.sol";
import {ERC1155} from "oz54/token/ERC1155/ERC1155.sol";
import {IERC1155Receiver} from "oz54/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "oz54/utils/introspection/IERC165.sol";

contract Token20 is ERC20, ERC20Permit {
    constructor() ERC20("Token", "TKN") ERC20Permit("Token") {}
    function mint(address to, uint256 v) external { _mint(to, v); }
}
contract Token721 is ERC721 {
    constructor() ERC721("Items", "ITM") {}
    function mint(address to, uint256 id) external { _safeMint(to, id); }
}
contract Token1155 is ERC1155 {
    constructor() ERC1155("https://example.invalid/{id}.json") {}
    function mint(address to, uint256 id, uint256 v) external { _mint(to, id, v, ""); }
    function mintBatch(address to, uint256[] memory ids, uint256[] memory vs) external { _mintBatch(to, ids, vs, ""); }
}
contract NoReceiver {}

contract HookAttacker is IERC721Receiver, IERC1155Receiver {
    Token721 public n721;
    Token1155 public n1155;
    bool public tried;
    bool public reentered;
    constructor(Token721 a, Token1155 b) { n721 = a; n1155 = b; }
    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == type(IERC1155Receiver).interfaceId || id == type(IERC165).interfaceId;
    }
    function onERC721Received(address, address from, uint256 id, bytes calldata) external returns (bytes4) {
        if (!tried) {
            tried = true;
            try n721.transferFrom(address(this), from, id) { reentered = true; } catch {}
        }
        return this.onERC721Received.selector;
    }
    function onERC1155Received(address, address from, uint256 id, uint256 v, bytes calldata) external returns (bytes4) {
        if (!tried) {
            tried = true;
            try n1155.safeTransferFrom(address(this), from, id, v, "") { reentered = true; } catch {}
        }
        return this.onERC1155Received.selector;
    }
    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155BatchReceived.selector;
    }
    function reset() external { tried = false; reentered = false; }
}

contract TokensTest is Test {
    Token20 t20;
    Token721 t721;
    Token1155 t1155;

    function setUp() public {
        vm.chainId(69797);
        t20 = new Token20();
        t721 = new Token721();
        t1155 = new Token1155();
    }

    function testFuzz_erc20TransfersConserveSupply(address a, address b, uint128 mintA, uint128 send) public {
        vm.assume(a != address(0) && b != address(0) && a != b);
        t20.mint(a, mintA);
        uint256 v = bound(send, 0, mintA);
        vm.prank(a);
        assertTrue(t20.transfer(b, v));
        assertEq(t20.balanceOf(a) + t20.balanceOf(b), t20.totalSupply());
        assertEq(t20.balanceOf(b), v);
        vm.prank(a);
        vm.expectRevert();
        t20.transfer(b, uint256(mintA) - v + 1);
    }

    function testFuzz_erc20AllowanceIsSpentExactly(uint128 allow, uint128 spend) public {
        address owner = address(0xA0);
        address spender = address(0xB0);
        t20.mint(owner, type(uint128).max);
        vm.prank(owner);
        t20.approve(spender, allow);
        uint256 s = bound(spend, 0, allow);
        vm.prank(spender);
        t20.transferFrom(owner, spender, s);
        assertEq(t20.allowance(owner, spender), uint256(allow) - s);
    }

    function _permitSig(uint256 pk, address spender, uint256 value, uint256 deadline) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        address owner = vm.addr(pk);
        bytes32 structHash = keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), owner, spender, value, t20.nonces(owner), deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", t20.DOMAIN_SEPARATOR(), structHash));
        return vm.sign(pk, digest);
    }

    function test_permitWorksOnceOnThisChainOnly() public {
        uint256 pk = 0xBEEF1;
        address owner = vm.addr(pk);
        (uint8 v, bytes32 r, bytes32 s) = _permitSig(pk, address(this), 100, block.timestamp + 1 hours);
        t20.permit(owner, address(this), 100, block.timestamp + 1 hours, v, r, s);
        assertEq(t20.allowance(owner, address(this)), 100);
        vm.expectRevert();
        t20.permit(owner, address(this), 100, block.timestamp + 1 hours, v, r, s);
    }

    function testFuzz_permitFromAnotherChainRejected(uint64 otherChain) public {
        vm.assume(otherChain != 69797 && otherChain != 0);
        uint256 pk = 0xBEEF2;
        address owner = vm.addr(pk);
        vm.chainId(otherChain);
        (uint8 v, bytes32 r, bytes32 s) = _permitSig(pk, address(this), 5, block.timestamp + 1 hours);
        vm.chainId(69797);
        vm.expectRevert();
        t20.permit(owner, address(this), 5, block.timestamp + 1 hours, v, r, s);
        assertEq(t20.allowance(owner, address(this)), 0);
    }

    function testFuzz_erc721OwnershipFollowsTransfers(uint256 id, address a, address b) public {
        vm.assume(a != address(0) && b != address(0) && a != b && a.code.length == 0 && b.code.length == 0);
        t721.mint(a, id);
        assertEq(t721.ownerOf(id), a);
        vm.prank(b);
        vm.expectRevert();
        t721.transferFrom(a, b, id);
        vm.prank(a);
        t721.approve(b, id);
        vm.prank(b);
        t721.transferFrom(a, b, id);
        assertEq(t721.ownerOf(id), b);
        assertEq(t721.balanceOf(a), 0);
        assertEq(t721.getApproved(id), address(0), "approval cleared");
    }

    function test_erc721SafeTransferToNonReceiverReverts() public {
        NoReceiver nr = new NoReceiver();
        vm.expectRevert();
        t721.mint(address(nr), 1);
    }

    function test_erc721ReentrancyThroughHookKeepsStateConsistent() public {
        HookAttacker atk = new HookAttacker(t721, t1155);
        t721.mint(address(this), 7);
        t721.safeTransferFrom(address(this), address(atk), 7);
        assertTrue(atk.tried());
        address owner = t721.ownerOf(7);
        assertTrue(owner == address(this) || owner == address(atk));
        assertEq(t721.balanceOf(address(this)) + t721.balanceOf(address(atk)), 1);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    function testFuzz_erc1155BatchBalances(uint8 nRaw, uint256 seed) public {
        uint256 n = bound(nRaw, 1, 20);
        uint256[] memory ids = new uint256[](n);
        uint256[] memory vs = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            ids[i] = uint256(keccak256(abi.encode(seed, i)));
            vs[i] = bound(uint256(keccak256(abi.encode(seed, "v", i))), 1, 1e30);
        }
        address a = address(0xAA);
        address b = address(0xBB);
        t1155.mintBatch(a, ids, vs);
        vm.prank(a);
        t1155.safeBatchTransferFrom(a, b, ids, vs, "");
        for (uint256 i = 0; i < n; i++) {
            assertEq(t1155.balanceOf(a, ids[i]), 0);
            assertEq(t1155.balanceOf(b, ids[i]), vs[i]);
        }
        vm.prank(a);
        vm.expectRevert();
        t1155.safeTransferFrom(a, b, ids[0], 1, "");
    }

    function test_erc1155ToNonReceiverReverts() public {
        NoReceiver nr = new NoReceiver();
        vm.expectRevert();
        t1155.mint(address(nr), 1, 1);
    }

    function test_erc1155ReentrancyThroughHookKeepsStateConsistent() public {
        HookAttacker atk = new HookAttacker(t721, t1155);
        t1155.mint(address(this), 3, 10);
        t1155.safeTransferFrom(address(this), address(atk), 3, 10, "");
        assertTrue(atk.tried());
        assertEq(t1155.balanceOf(address(this), 3) + t1155.balanceOf(address(atk), 3), 10, "no tokens created or lost");
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC1155Receiver.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external pure returns (bytes4) {
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == type(IERC1155Receiver).interfaceId || id == type(IERC165).interfaceId;
    }
}

contract TokenHandler is Test {
    Token20 public t20;
    Token1155 public t1155;
    address[4] public actors = [address(0x101), address(0x102), address(0x103), address(0x104)];
    uint256 public minted20;
    mapping(uint256 => uint256) public minted1155;

    constructor(Token20 a, Token1155 b) { t20 = a; t1155 = b; }

    function mint20(uint8 who, uint96 v) external {
        t20.mint(actors[who % 4], v);
        minted20 += v;
    }
    function transfer20(uint8 from, uint8 to, uint96 v) external {
        address f = actors[from % 4];
        uint256 amt = bound(v, 0, t20.balanceOf(f));
        vm.prank(f);
        t20.transfer(actors[to % 4], amt);
    }
    function burnAttempt20(uint8 from, uint96 v) external {
        address f = actors[from % 4];
        vm.prank(f);
        try t20.transfer(address(0), v) { revert("sent to zero"); } catch {}
    }
    function mint1155(uint8 who, uint8 id, uint96 v) external {
        t1155.mint(actors[who % 4], id % 5, v);
        minted1155[id % 5] += v;
    }
    function transfer1155(uint8 from, uint8 to, uint8 id, uint96 v) external {
        address f = actors[from % 4];
        uint256 amt = bound(v, 0, t1155.balanceOf(f, id % 5));
        vm.prank(f);
        t1155.safeTransferFrom(f, actors[to % 4], id % 5, amt, "");
    }
}

contract TokensInvariantTest is Test {
    Token20 t20;
    Token1155 t1155;
    TokenHandler h;

    function setUp() public {
        t20 = new Token20();
        t1155 = new Token1155();
        h = new TokenHandler(t20, t1155);
        targetContract(address(h));
    }

    function invariant_erc20SupplyMatchesBalances() public view {
        uint256 sum;
        for (uint256 i = 0; i < 4; i++) sum += t20.balanceOf(h.actors(i));
        assertEq(sum, t20.totalSupply());
        assertEq(t20.totalSupply(), h.minted20());
    }

    function invariant_erc1155NoBalanceFromNowhere() public view {
        for (uint256 id = 0; id < 5; id++) {
            uint256 sum;
            for (uint256 i = 0; i < 4; i++) sum += t1155.balanceOf(h.actors(i), id);
            assertEq(sum, h.minted1155(id));
        }
    }
}
