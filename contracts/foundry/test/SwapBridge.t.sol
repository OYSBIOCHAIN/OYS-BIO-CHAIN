// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {OysBioSwapBridge, IOysBioDexRouter, IWarpRoute} from "oysbio/OysBioSwapBridge.sol";

/// Synthetic warp route stand-in (burns from the caller and quotes like Hyperlane 12.3.0 HypERC20).
contract FuzzWarp is ERC20 {
    struct Quote {
        address token;
        uint256 amount;
    }

    uint256 public nativeFee;
    uint256 public lastAmount;
    uint256 public lastValue;
    bytes32 public lastRecipient;

    constructor() ERC20("Bridged Ether", "brETH") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function setNativeFee(uint256 f) external {
        nativeFee = f;
    }

    function token() external view returns (address) {
        return address(this);
    }

    function quoteTransferRemote(uint32 d, bytes32, uint256 amount) external view returns (Quote[] memory q) {
        require(d == 11155111, "No router enrolled for domain");
        q = new Quote[](3);
        q[0] = Quote(address(0), nativeFee);
        q[1] = Quote(address(this), amount);
        q[2] = Quote(address(this), 0);
    }

    function transferRemote(uint32 d, bytes32 r, uint256 amount) external payable returns (bytes32) {
        require(d == 11155111, "No router enrolled for domain");
        require(msg.value >= nativeFee, "fee");
        _burn(msg.sender, amount);
        lastAmount = amount;
        lastValue = msg.value;
        lastRecipient = r;
        return keccak256(abi.encode(d, r, amount, block.number));
    }
}

contract FuzzToken is ERC20 {
    constructor(string memory s) ERC20(s, s) {
        _mint(msg.sender, 1e30);
    }
}

interface IV2Router {
    function addLiquidityETH(address token, uint256 a, uint256 aMin, uint256 eMin, address to, uint256 deadline) external payable returns (uint256, uint256, uint256);
    function addLiquidity(address a, address b, uint256 x, uint256 y, uint256 xMin, uint256 yMin, address to, uint256 deadline) external returns (uint256, uint256, uint256);
    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory);
}

/// Fuzzed amounts and paths through the real OysBio DEX code (contracts/vendor/uniswap-v2): the amount bridged is
/// always exactly the router's quote, the caller pays exactly the amount plus the quoted fee (the rest comes back),
/// and the contract never keeps a token, a coin or an allowance.
contract SwapBridgeTest is Test {
    uint32 constant DEST = 11155111;
    address woys;
    address factory;
    IV2Router router;
    FuzzWarp warp;
    FuzzToken usd;
    FuzzToken btc;
    OysBioSwapBridge sb;
    address user = address(0xA11CE);

    function _vendor(string memory name, bytes memory args) internal returns (address a) {
        bytes memory code = vm.parseJsonBytes(vm.readFile(string.concat("../vendor/uniswap-v2/", name, ".json")), ".bytecode");
        bytes memory init = abi.encodePacked(code, args);
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        require(a != address(0), name);
    }

    function setUp() public {
        woys = _vendor("WOYS", "");
        factory = _vendor("UniswapV2Factory", abi.encode(address(this)));
        router = IV2Router(_vendor("UniswapV2Router02", abi.encode(factory, woys)));
        warp = new FuzzWarp();
        usd = new FuzzToken("tUSD");
        btc = new FuzzToken("tBTC");
        warp.mint(address(this), 1_000 ether);
        warp.approve(address(router), type(uint256).max);
        usd.approve(address(router), type(uint256).max);
        btc.approve(address(router), type(uint256).max);
        vm.deal(address(this), 10_000_000 ether);
        // 1 bridged ETH = 10,000 OYS; 1 OYS = 0.30 USD; 1 BTC = 30 bridged ETH = 90,000 USD (and a direct USD/bridged pool)
        router.addLiquidityETH{value: 1_000_000 ether}(address(warp), 100 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidityETH{value: 1_000_000 ether}(address(usd), 300_000 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidity(address(btc), address(warp), 10 ether, 300 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidity(address(usd), address(warp), 30_000 ether, 10 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidity(address(btc), address(usd), 10 ether, 900_000 ether, 0, 0, address(this), block.timestamp);
        sb = new OysBioSwapBridge(IOysBioDexRouter(address(router)), IWarpRoute(address(warp)));
    }

    function _holdsNothing() internal view {
        assertEq(address(sb).balance, 0, "coin left");
        assertEq(warp.balanceOf(address(sb)), 0, "bridged token left");
        assertEq(usd.balanceOf(address(sb)), 0, "usd left");
        assertEq(btc.balanceOf(address(sb)), 0, "btc left");
        assertEq(ERC20(woys).balanceOf(address(sb)), 0, "woys left");
        assertEq(usd.allowance(address(sb), address(router)), 0, "usd allowance left");
        assertEq(btc.allowance(address(sb), address(router)), 0, "btc allowance left");
    }

    function testFuzz_nativeIn(uint256 amountIn, uint256 fee, uint256 extra) public {
        amountIn = bound(amountIn, 1e6, 200_000 ether);
        fee = bound(fee, 0, 1 ether);
        extra = bound(extra, 0, 1 ether);
        warp.setNativeFee(fee);
        address[] memory path = new address[](2);
        path[0] = woys;
        path[1] = address(warp);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        vm.assume(q[1] > 0);
        vm.deal(user, amountIn + fee + extra);
        vm.prank(user);
        (, uint256 bridged) = sb.swapAndBridge{value: amountIn + fee + extra}(address(0), amountIn, q[1], path, DEST, bytes32(uint256(uint160(user))), block.timestamp);
        assertEq(bridged, q[1], "bridged = quote");
        assertEq(warp.lastAmount(), q[1]);
        assertEq(warp.lastValue(), fee, "route gets exactly its fee");
        assertEq(user.balance, extra, "the extra comes back");
        _holdsNothing();
    }

    function testFuzz_tokenIn(uint256 amountIn, uint8 route) public {
        address[] memory path;
        FuzzToken tin;
        route = uint8(bound(route, 0, 3));
        if (route == 0) {
            // tUSD -> WOYS -> bridged
            tin = usd;
            path = new address[](3);
            path[0] = address(usd);
            path[1] = woys;
            path[2] = address(warp);
        } else if (route == 1) {
            // tUSD -> bridged (direct pool)
            tin = usd;
            path = new address[](2);
            path[0] = address(usd);
            path[1] = address(warp);
        } else if (route == 2) {
            // tBTC -> bridged
            tin = btc;
            path = new address[](2);
            path[0] = address(btc);
            path[1] = address(warp);
        } else {
            // tBTC -> tUSD -> WOYS -> bridged (three pools)
            tin = btc;
            path = new address[](4);
            path[0] = address(btc);
            path[1] = address(usd);
            path[2] = woys;
            path[3] = address(warp);
        }
        amountIn = bound(amountIn, 1e6, address(tin) == address(btc) ? 5 ether : 100_000 ether);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        vm.assume(q[q.length - 1] > 0);
        tin.transfer(user, amountIn);
        vm.startPrank(user);
        tin.approve(address(sb), amountIn);
        (, uint256 bridged) = sb.swapAndBridge(address(tin), amountIn, q[q.length - 1], path, DEST, bytes32(uint256(uint160(user))), block.timestamp);
        vm.stopPrank();
        assertEq(bridged, q[q.length - 1], "bridged = quote");
        assertEq(tin.balanceOf(user), 0, "all paid");
        assertEq(tin.allowance(user, address(sb)), 0, "approval used up");
        _holdsNothing();
    }

    function testFuzz_slippageAlwaysEnforced(uint256 amountIn, uint256 above) public {
        amountIn = bound(amountIn, 1e9, 100_000 ether);
        above = bound(above, 1, 1 ether);
        address[] memory path = new address[](2);
        path[0] = woys;
        path[1] = address(warp);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        vm.deal(user, amountIn);
        vm.prank(user);
        vm.expectRevert(bytes("UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT"));
        sb.swapAndBridge{value: amountIn}(address(0), amountIn, q[1] + above, path, DEST, bytes32(uint256(uint160(user))), block.timestamp);
    }
}
