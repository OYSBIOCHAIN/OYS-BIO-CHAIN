// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioTimelock} from "oysbio/OysBioTimelock.sol";
import {OysBioMultiSenderV2} from "oysbio/OysBioMultiSenderV2.sol";
import {TimelockController} from "oz54/governance/TimelockController.sol";
import {IAccessControl} from "oz54/access/IAccessControl.sol";
import {IERC20} from "oz54/token/ERC20/IERC20.sol";

contract GovernanceTest is Test {
    uint256 constant DELAY = 48 hours;
    address constant SAFE = address(0x5AFE);
    address constant GUARDIAN = address(0x6A2D);
    OysBioTimelock tl;
    OysBioMultiSenderV2 ms;

    function setUp() public {
        address[] memory p = new address[](1);
        p[0] = SAFE;
        address[] memory c = new address[](1);
        c[0] = GUARDIAN;
        address[] memory e = new address[](1);
        e[0] = address(0);
        tl = new OysBioTimelock(DELAY, p, c, e, address(0));
        ms = new OysBioMultiSenderV2(address(tl), GUARDIAN);
        vm.deal(address(tl), 1000 ether);
    }

    function _schedule(address to, uint256 v, bytes32 salt) internal returns (bytes32 id) {
        id = tl.hashOperation(to, v, "", bytes32(0), salt);
        vm.prank(SAFE);
        tl.schedule(to, v, "", bytes32(0), salt, DELAY);
    }

    function testFuzz_noExecutionBeforeTheDelay(uint32 earlyRaw, address runner, uint96 amountRaw) public {
        vm.assume(runner != address(0) && runner.code.length == 0);
        uint256 amount = bound(amountRaw, 1, 1000 ether);
        address to = address(0xB0B);
        bytes32 id = _schedule(to, amount, keccak256(abi.encode(earlyRaw, amount)));
        uint256 readyAt = block.timestamp + DELAY;
        assertEq(tl.getTimestamp(id), readyAt);
        vm.warp(block.timestamp + bound(earlyRaw, 0, DELAY - 1));
        vm.prank(runner);
        vm.expectRevert();
        tl.execute(to, amount, "", bytes32(0), keccak256(abi.encode(earlyRaw, amount)));
        vm.warp(readyAt);
        vm.prank(runner);
        tl.execute(to, amount, "", bytes32(0), keccak256(abi.encode(earlyRaw, amount)));
        assertEq(to.balance, amount);
        assertTrue(tl.isOperationDone(id));
        vm.prank(runner);
        vm.expectRevert();
        tl.execute(to, amount, "", bytes32(0), keccak256(abi.encode(earlyRaw, amount)));
    }

    function testFuzz_onlyTheSafeQueuesAndNeverFaster(address caller, uint32 delayRaw) public {
        vm.assume(caller != SAFE);
        bytes32 role = tl.PROPOSER_ROLE();
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, caller, role));
        tl.schedule(address(1), 1, "", bytes32(0), bytes32(0), DELAY);
        uint256 d = bound(delayRaw, 0, DELAY - 1);
        vm.prank(SAFE);
        vm.expectRevert(abi.encodeWithSelector(TimelockController.TimelockInsufficientDelay.selector, d, DELAY));
        tl.schedule(address(1), 1, "", bytes32(0), bytes32(0), d);
    }

    function testFuzz_cancel(address caller, bool byGuardian) public {
        vm.assume(caller != SAFE && caller != GUARDIAN);
        bytes32 id = _schedule(address(0xB0B), 5 ether, bytes32("c"));
        bytes32 role = tl.CANCELLER_ROLE();
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, caller, role));
        tl.cancel(id);
        vm.prank(byGuardian ? GUARDIAN : SAFE);
        tl.cancel(id);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert();
        tl.execute(address(0xB0B), 5 ether, "", bytes32(0), bytes32("c"));
        assertEq(address(0xB0B).balance, 0);
    }

    function test_guardianHasNoOtherPower() public {
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), GUARDIAN));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), GUARDIAN));
        assertFalse(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), SAFE));
        assertTrue(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), address(tl)));
        bytes32 proposer = tl.PROPOSER_ROLE();
        vm.startPrank(GUARDIAN);
        vm.expectRevert();
        tl.schedule(address(1), 1, "", bytes32(0), bytes32(0), DELAY);
        vm.expectRevert(abi.encodeWithSelector(TimelockController.TimelockUnauthorizedCaller.selector, GUARDIAN));
        tl.updateDelay(1);
        vm.expectRevert();
        tl.grantRole(proposer, GUARDIAN);
        vm.stopPrank();
    }

    function testFuzz_pauseRoles(address caller) public {
        vm.assume(caller != GUARDIAN && caller != address(tl));
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotGuardian.selector, caller));
        ms.pause();
        vm.prank(GUARDIAN);
        ms.pause();
        assertTrue(ms.paused());
        address[] memory r = new address[](1);
        r[0] = address(0xB0B);
        uint256[] memory a = new uint256[](1);
        a[0] = 1;
        vm.deal(caller, 2);
        vm.startPrank(caller);
        vm.expectRevert(OysBioMultiSenderV2.EnforcedPause.selector);
        ms.disperseNativeEqual{value: 1}(bytes32(0), r, 1);
        vm.expectRevert(OysBioMultiSenderV2.EnforcedPause.selector);
        ms.disperseNativeVariable{value: 1}(bytes32(0), r, a);
        vm.expectRevert(OysBioMultiSenderV2.EnforcedPause.selector);
        ms.disperseTokenEqual(bytes32(0), IERC20(address(0xDEAD)), r, 1);
        vm.expectRevert(OysBioMultiSenderV2.EnforcedPause.selector);
        ms.disperseTokenVariable(bytes32(0), IERC20(address(0xDEAD)), r, a);
        vm.stopPrank();
        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotAdmin.selector, GUARDIAN));
        ms.unpause();
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotAdmin.selector, caller));
        ms.unpause();
    }

    function test_unpauseThroughTheTimelock() public {
        vm.prank(GUARDIAN);
        ms.pause();
        bytes memory data = abi.encodeCall(OysBioMultiSenderV2.unpause, ());
        vm.prank(SAFE);
        tl.schedule(address(ms), 0, data, bytes32(0), bytes32("u"), DELAY);
        vm.warp(block.timestamp + DELAY - 1);
        vm.expectRevert();
        tl.execute(address(ms), 0, data, bytes32(0), bytes32("u"));
        vm.warp(block.timestamp + 1);
        tl.execute(address(ms), 0, data, bytes32(0), bytes32("u"));
        assertFalse(ms.paused());
        address[] memory r = new address[](1);
        r[0] = address(0xB0B);
        vm.deal(address(this), 1);
        ms.disperseNativeEqual{value: 1}(bytes32(0), r, 1);
        assertEq(address(0xB0B).balance, 1);
    }

    function testFuzz_onlyTheAdminChangesRoles(address caller, address newAccount) public {
        vm.assume(caller != address(tl) && newAccount != address(0));
        vm.startPrank(caller);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotAdmin.selector, caller));
        ms.setGuardian(newAccount);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotAdmin.selector, caller));
        ms.transferAdmin(newAccount);
        vm.stopPrank();
        vm.startPrank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotAdmin.selector, GUARDIAN));
        ms.transferAdmin(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(OysBioMultiSenderV2.NotAdmin.selector, GUARDIAN));
        ms.setGuardian(newAccount);
        vm.stopPrank();
        assertEq(ms.admin(), address(tl));
        assertEq(ms.guardian(), GUARDIAN);
        vm.startPrank(address(tl));
        ms.setGuardian(newAccount);
        ms.transferAdmin(newAccount);
        vm.stopPrank();
        assertEq(ms.guardian(), newAccount);
        assertEq(ms.admin(), newAccount);
    }

    function test_constructorRefusesZeroAddresses() public {
        vm.expectRevert(OysBioMultiSenderV2.ZeroAddress.selector);
        new OysBioMultiSenderV2(address(0), GUARDIAN);
        vm.expectRevert(OysBioMultiSenderV2.ZeroAddress.selector);
        new OysBioMultiSenderV2(address(tl), address(0));
    }
}

contract TimelockHandler is Test {
    OysBioTimelock public tl;
    address public safe;
    address public guardian;
    uint256 public paid;
    uint256 public violations;
    bytes32[] public ids;
    mapping(bytes32 => uint256) public amountOf;
    mapping(bytes32 => uint256) public queuedAt;
    mapping(bytes32 => bytes32) public saltOf;
    mapping(bytes32 => bool) public ran;
    uint256 nonce;

    constructor(OysBioTimelock t, address s, address g) {
        tl = t;
        safe = s;
        guardian = g;
    }

    function queue(uint96 amountRaw) external {
        uint256 amount = bound(amountRaw, 1, 10 ether);
        bytes32 salt = bytes32(++nonce);
        bytes32 id = tl.hashOperation(address(0xB0B), amount, "", bytes32(0), salt);
        vm.prank(safe);
        tl.schedule(address(0xB0B), amount, "", bytes32(0), salt, tl.getMinDelay());
        ids.push(id);
        amountOf[id] = amount;
        queuedAt[id] = block.timestamp;
        saltOf[id] = salt;
    }

    function warp(uint32 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 3 days));
    }

    function execute(uint256 i, address runner) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        vm.prank(runner == address(0) ? address(1) : runner);
        try tl.execute(address(0xB0B), amountOf[id], "", bytes32(0), saltOf[id]) {
            if (block.timestamp < queuedAt[id] + 48 hours || ran[id]) violations++;
            ran[id] = true;
            paid += amountOf[id];
        } catch {}
    }

    function cancel(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        vm.prank(guardian);
        try tl.cancel(id) {} catch {}
    }

    function attack(address who, uint96 amountRaw) external {
        vm.assume(who != safe && who != address(tl));
        vm.startPrank(who);
        try tl.schedule(address(0xBAD), bound(amountRaw, 1, 1 ether), "", bytes32(0), bytes32(++nonce), 0) {
            violations++;
        } catch {}
        try tl.updateDelay(0) {
            violations++;
        } catch {}
        vm.stopPrank();
    }

    function idCount() external view returns (uint256) {
        return ids.length;
    }
}

contract TimelockInvariantTest is Test {
    OysBioTimelock tl;
    TimelockHandler h;

    function setUp() public {
        address[] memory p = new address[](1);
        p[0] = address(0x5AFE);
        address[] memory c = new address[](1);
        c[0] = address(0x6A2D);
        address[] memory e = new address[](1);
        e[0] = address(0);
        tl = new OysBioTimelock(48 hours, p, c, e, address(0));
        vm.deal(address(tl), 10_000 ether);
        h = new TimelockHandler(tl, address(0x5AFE), address(0x6A2D));
        targetContract(address(h));
    }

    function invariant_onlyAfterTheDelay() public view {
        assertEq(h.violations(), 0);
        assertEq(address(0xB0B).balance, h.paid());
        assertEq(address(tl).balance, 10_000 ether - h.paid());
        assertEq(address(0xBAD).balance, 0);
    }

    function invariant_rulesUnchanged() public view {
        assertEq(tl.getMinDelay(), 48 hours);
        assertTrue(tl.hasRole(tl.PROPOSER_ROLE(), address(0x5AFE)));
        assertFalse(tl.hasRole(tl.PROPOSER_ROLE(), address(0x6A2D)));
        assertTrue(tl.hasRole(tl.DEFAULT_ADMIN_ROLE(), address(tl)));
    }
}

contract PauseHandler is Test {
    OysBioMultiSenderV2 public ms;
    address public admin;
    address public guardian;
    uint256 public violations;
    uint256 public sentWhileOpen;

    constructor(OysBioMultiSenderV2 m, address a, address g) {
        ms = m;
        admin = a;
        guardian = g;
    }

    function pause(uint8 who) external {
        address caller = who % 3 == 0 ? guardian : who % 3 == 1 ? admin : address(uint160(who) + 1000);
        vm.prank(caller);
        try ms.pause() {
            if (caller != guardian && caller != admin) violations++;
        } catch {}
    }

    function unpause(uint8 who) external {
        address caller = who % 3 == 0 ? guardian : who % 3 == 1 ? admin : address(uint160(who) + 1000);
        bool wasPaused = ms.paused();
        vm.prank(caller);
        try ms.unpause() {
            if (caller != admin && wasPaused) violations++;
        } catch {}
    }

    function takeOver(uint8 who, address target) external {
        address caller = who % 2 == 0 ? guardian : address(uint160(who) + 1000);
        if (target == address(0)) target = address(0xE11);
        vm.startPrank(caller);
        try ms.transferAdmin(target) {
            violations++;
        } catch {}
        try ms.setGuardian(target) {
            violations++;
        } catch {}
        vm.stopPrank();
    }

    function disperse(uint64 amountRaw) external {
        uint256 amount = bound(amountRaw, 1, 1 ether);
        address[] memory r = new address[](1);
        r[0] = address(0xB0B);
        bool wasPaused = ms.paused();
        vm.deal(address(this), amount);
        try ms.disperseNativeEqual{value: amount}(bytes32(0), r, amount) {
            if (wasPaused) violations++;
            sentWhileOpen += amount;
        } catch {}
    }
}

contract PauseInvariantTest is Test {
    OysBioMultiSenderV2 ms;
    PauseHandler h;

    function setUp() public {
        ms = new OysBioMultiSenderV2(address(0xAD), address(0x6A2D));
        h = new PauseHandler(ms, address(0xAD), address(0x6A2D));
        targetContract(address(h));
    }

    function invariant_pauseHolds() public view {
        assertEq(h.violations(), 0);
        assertEq(address(0xB0B).balance, h.sentWhileOpen());
        assertEq(address(ms).balance, 0);
        assertEq(ms.admin(), address(0xAD));
        assertEq(ms.guardian(), address(0x6A2D));
    }
}
