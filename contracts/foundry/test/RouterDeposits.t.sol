// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {DepositTerms, IShieldEntrypoint, IShieldPool} from "oysbio/intents/OysBioIntentDeposits.sol";
import {OysBioRouterDeposits, RouterDepositAccount, IRouterDepositsRouter} from "oysbio/intents/OysBioRouterDeposits.sol";

/// Synthetic warp route stand-in (burns from the caller and quotes like Hyperlane 12.3.0 HypERC20).
contract RDWarp is ERC20 {
    struct Quote {
        address token;
        uint256 amount;
    }

    uint256 public nativeFee;
    uint256 public lastAmount;
    uint256 public lastValue;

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

    function transferRemote(uint32 d, bytes32, uint256 amount) external payable returns (bytes32) {
        require(d == 11155111, "No router enrolled for domain");
        require(msg.value >= nativeFee, "fee");
        _burn(msg.sender, amount);
        lastAmount = amount;
        lastValue = msg.value;
        return keccak256(abi.encode(d, amount, block.number));
    }
}

contract RDToken is ERC20 {
    constructor(string memory s) ERC20(s, s) {
        _mint(msg.sender, 1e30);
    }
}

/// Privacy pool stand-ins: the entrypoint records the caller as depositor and the value of each deposit.
contract RDPool {
    /// a pool of the native coin, as Privacy Pools names it
    address public constant ASSET = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;
    mapping(uint256 => address) public depositors;
    mapping(uint256 => uint256) public values;
    uint256 public nonce;

    function deposit(address depositor) external payable returns (uint256 label) {
        label = ++nonce;
        depositors[label] = depositor;
        values[label] = msg.value;
    }
}

contract RDEntrypoint {
    RDPool public immutable pool;
    mapping(uint256 => bool) public used;

    constructor(RDPool p) {
        pool = p;
    }

    function deposit(uint256 precommitment) external payable returns (uint256) {
        require(!used[precommitment], "used");
        used[precommitment] = true;
        return pool.deposit{value: msg.value}(msg.sender);
    }
}

interface IRDV2Router {
    function addLiquidityETH(address token, uint256 a, uint256 aMin, uint256 eMin, address to, uint256 deadline) external payable returns (uint256, uint256, uint256);
    function addLiquidity(address a, address b, uint256 x, uint256 y, uint256 xMin, uint256 yMin, address to, uint256 deadline) external returns (uint256, uint256, uint256);
    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory);
}

/// Fuzzed amounts, paths and actions through the real OysBio DEX code (contracts/vendor/uniswap-v2): a deposit address
/// always delivers exactly the router's amount for its path, never less than its minimum, to the place its terms name;
/// the caller keeps only what is left of its own value; and the deposit address never keeps a token, a coin or an
/// allowance after execute. A minimum above what the pools give always reverts with nothing moved.
contract RouterDepositsTest is Test {
    uint32 constant DEST = 11155111;
    address woys;
    address factory;
    IRDV2Router router;
    RDWarp warp;
    RDToken usd;
    RDToken btc;
    RDPool pool;
    RDEntrypoint entry;
    OysBioRouterDeposits rd;
    address recipient = address(0xB0B);
    address refundTo = address(0xA11CE);
    address keeper = address(0xCAFE);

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
        router = IRDV2Router(_vendor("UniswapV2Router02", abi.encode(factory, woys)));
        warp = new RDWarp();
        usd = new RDToken("tUSD");
        btc = new RDToken("tBTC");
        warp.mint(address(this), 1_000 ether);
        warp.approve(address(router), type(uint256).max);
        usd.approve(address(router), type(uint256).max);
        btc.approve(address(router), type(uint256).max);
        vm.deal(address(this), 10_000_000 ether);
        router.addLiquidityETH{value: 1_000_000 ether}(address(warp), 100 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidityETH{value: 1_000_000 ether}(address(usd), 300_000 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidity(address(btc), address(warp), 10 ether, 300 ether, 0, 0, address(this), block.timestamp);
        router.addLiquidity(address(btc), address(usd), 10 ether, 900_000 ether, 0, 0, address(this), block.timestamp);
        pool = new RDPool();
        entry = new RDEntrypoint(pool);
        rd = new OysBioRouterDeposits(IRouterDepositsRouter(address(router)), IShieldEntrypoint(address(entry)), IShieldPool(address(pool)));
    }

    function _terms(address tin, uint256 minIn, address tout, uint256 minOut, uint8 action, uint256 salt) internal view returns (DepositTerms memory t) {
        t.tokenIn = tin;
        t.minAmountIn = minIn;
        t.tokenOut = tout;
        t.minAmountOut = minOut;
        t.action = action;
        if (action == 0) t.to = recipient;
        if (action == 1) {
            t.destination = DEST;
            t.remoteRecipient = bytes32(uint256(uint160(recipient)));
        }
        if (action == 2) t.precommitment = uint256(keccak256(abi.encode("precommitment", salt))) | 1;
        t.refundTo = refundTo;
        t.deadline = block.timestamp + 1800;
        t.quoteId = keccak256(abi.encode(salt));
    }

    function _fund(address token, address dep, uint256 amount) internal {
        if (token == address(0)) vm.deal(dep, dep.balance + amount);
        else ERC20(token).transfer(dep, amount);
    }

    function _empty(address dep) internal view {
        assertEq(dep.balance, 0, "coin left");
        assertEq(warp.balanceOf(dep), 0, "bridged token left");
        assertEq(usd.balanceOf(dep), 0, "usd left");
        assertEq(btc.balanceOf(dep), 0, "btc left");
        assertEq(ERC20(woys).balanceOf(dep), 0, "woys left");
        assertEq(usd.allowance(dep, address(router)), 0, "usd allowance left");
        assertEq(btc.allowance(dep, address(router)), 0, "btc allowance left");
    }

    function _path(uint8 kind) internal view returns (address tin, address tout, address[] memory path) {
        if (kind == 0) {
            (tin, tout) = (address(usd), address(0));
            path = new address[](2);
            (path[0], path[1]) = (address(usd), woys);
        } else if (kind == 1) {
            (tin, tout) = (address(0), address(usd));
            path = new address[](2);
            (path[0], path[1]) = (woys, address(usd));
        } else if (kind == 2) {
            (tin, tout) = (address(btc), address(warp));
            path = new address[](2);
            (path[0], path[1]) = (address(btc), address(warp));
        } else {
            (tin, tout) = (address(btc), address(0));
            path = new address[](3);
            (path[0], path[1], path[2]) = (address(btc), address(usd), woys);
        }
    }

    /// pay: the recipient gets exactly the router's amount; nothing stays; the keeper spends nothing but gas
    function testFuzz_pay(uint256 amountIn, uint8 kind, uint256 extra, uint256 salt) public {
        kind = uint8(bound(kind, 0, 3));
        (address tin, address tout, address[] memory path) = _path(kind);
        amountIn = bound(amountIn, 1e9, tin == address(btc) ? 5 ether : tin == address(0) ? 200_000 ether : 100_000 ether);
        extra = bound(extra, 0, 1 ether);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        uint256 out = q[q.length - 1];
        vm.assume(out > 0);
        DepositTerms memory t = _terms(tin, amountIn, tout, out, 0, salt);
        address dep = rd.addressOf(t);
        _fund(tin, dep, amountIn);
        uint256 before = tout == address(0) ? recipient.balance : ERC20(tout).balanceOf(recipient);
        vm.deal(keeper, extra);
        vm.prank(keeper);
        rd.execute{value: extra}(t, path);
        uint256 got = (tout == address(0) ? recipient.balance : ERC20(tout).balanceOf(recipient)) - before;
        assertEq(got, out, "recipient gets the router amount");
        assertEq(keeper.balance, extra, "the keeper gets its value back");
        _empty(dep);
    }

    /// bridge: exactly the router's amount leaves through the route; the route gets exactly its fee
    function testFuzz_bridge(uint256 amountIn, uint256 fee, uint256 extra, bool coinIn, uint256 salt) public {
        fee = bound(fee, 0, 1 ether);
        extra = bound(extra, 0, 1 ether);
        warp.setNativeFee(fee);
        address tin = coinIn ? address(0) : address(btc);
        address[] memory path = new address[](2);
        (path[0], path[1]) = (coinIn ? woys : address(btc), address(warp));
        amountIn = bound(amountIn, 1e9, coinIn ? 200_000 ether : 5 ether);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        vm.assume(q[1] > 0);
        DepositTerms memory t = _terms(tin, amountIn, address(warp), q[1], 1, salt);
        address dep = rd.addressOf(t);
        _fund(tin, dep, amountIn);
        vm.deal(keeper, fee + extra);
        vm.prank(keeper);
        rd.execute{value: fee + extra}(t, path);
        assertEq(warp.lastAmount(), q[1], "bridged = router amount");
        assertEq(warp.lastValue(), fee, "the route gets exactly its fee");
        assertEq(keeper.balance, extra, "the rest comes back");
        assertEq(address(rd).balance, 0, "the factory keeps nothing");
        _empty(dep);
    }

    /// shield: exactly the router's amount goes into the pool, with the deposit address as depositor
    function testFuzz_shield(uint256 amountIn, uint256 salt) public {
        amountIn = bound(amountIn, 1e9, 100_000 ether);
        address[] memory path = new address[](2);
        (path[0], path[1]) = (address(usd), woys);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        vm.assume(q[1] > 0);
        DepositTerms memory t = _terms(address(usd), amountIn, address(0), q[1], 2, salt);
        address dep = rd.addressOf(t);
        _fund(address(usd), dep, amountIn);
        vm.prank(keeper);
        rd.execute(t, path);
        uint256 label = pool.nonce();
        assertEq(pool.depositors(label), dep, "the deposit address is the depositor");
        assertEq(pool.values(label), q[1], "the pool got the router amount");
        _empty(dep);
    }

    /// a minimum above what the pools give always reverts, and the deposit stays where it was
    function testFuzz_minimumAlwaysEnforced(uint256 amountIn, uint256 above, uint8 kind, uint256 salt) public {
        kind = uint8(bound(kind, 0, 3));
        (address tin, address tout, address[] memory path) = _path(kind);
        amountIn = bound(amountIn, 1e9, tin == address(btc) ? 5 ether : 100_000 ether);
        above = bound(above, 1, 1 ether);
        uint256[] memory q = router.getAmountsOut(amountIn, path);
        DepositTerms memory t = _terms(tin, amountIn, tout, q[q.length - 1] + above, 0, salt);
        address dep = rd.addressOf(t);
        _fund(tin, dep, amountIn);
        vm.prank(keeper);
        vm.expectRevert();
        rd.execute(t, path);
        assertEq(tin == address(0) ? dep.balance : ERC20(tin).balanceOf(dep), amountIn, "the deposit stays");
    }

    /// whatever the path the keeper chooses, it must start at the token in and end at the token out
    function testFuzz_pathEnds(address a, address b, uint256 salt) public {
        vm.assume(a != address(usd) && b != woys);
        DepositTerms memory t = _terms(address(usd), 1 ether, address(0), 1, 0, salt);
        address dep = rd.addressOf(t);
        _fund(address(usd), dep, 1 ether);
        address[] memory path = new address[](2);
        (path[0], path[1]) = (a, woys);
        vm.expectRevert(bytes("RouterDeposit: path must start at the token in"));
        rd.execute(t, path);
        (path[0], path[1]) = (address(usd), b);
        vm.expectRevert(bytes("RouterDeposit: path must end at the token out"));
        rd.execute(t, path);
    }

    /// after the deadline everything goes to the refund address, and nowhere else
    function testFuzz_refund(uint256 amountIn, uint256 stray, uint256 salt) public {
        amountIn = bound(amountIn, 1, 100_000 ether);
        stray = bound(stray, 0, 10 ether);
        DepositTerms memory t = _terms(address(usd), amountIn, address(0), 1, 0, salt);
        address dep = rd.addressOf(t);
        _fund(address(usd), dep, amountIn);
        vm.deal(dep, stray);
        vm.expectRevert(bytes("RouterDeposit: not refundable before the deadline"));
        rd.refund(t);
        vm.warp(t.deadline + 1);
        uint256 r0 = usd.balanceOf(refundTo);
        uint256 c0 = refundTo.balance;
        vm.prank(keeper);
        rd.refund(t);
        assertEq(usd.balanceOf(refundTo) - r0, amountIn);
        assertEq(refundTo.balance - c0, stray);
        _empty(dep);
    }
}
