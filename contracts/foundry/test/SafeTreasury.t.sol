// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";

interface ISafe {
    function setup(address[] calldata owners, uint256 threshold, address to, bytes calldata data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver) external;
    function execTransaction(address to, uint256 value, bytes calldata data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address payable refundReceiver, bytes memory signatures) external payable returns (bool);
    function getTransactionHash(address to, uint256 value, bytes calldata data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 nonce) external view returns (bytes32);
    function nonce() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function isOwner(address owner) external view returns (bool);
    function addOwnerWithThreshold(address owner, uint256 threshold) external;
    function changeThreshold(uint256 threshold) external;
}

interface IFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce) external returns (address);
}

abstract contract SafeBase is Test {
    address singleton;
    IFactory factory;
    address handler;

    function _deploy(string memory name) internal returns (address a) {
        string memory json = vm.readFile(string.concat("../vendor/safe-1.4.1/", name, ".json"));
        bytes memory code = vm.parseJsonBytes(json, ".bytecode");
        assembly {
            a := create(0, add(code, 0x20), mload(code))
        }
        require(a != address(0), name);
    }

    function _deploySafeContracts() internal {
        singleton = _deploy("SafeL2");
        factory = IFactory(_deploy("SafeProxyFactory"));
        handler = _deploy("CompatibilityFallbackHandler");
    }

    function _createSafe(address[] memory owners, uint256 threshold, uint256 salt) internal returns (ISafe) {
        bytes memory init = abi.encodeCall(ISafe.setup, (owners, threshold, address(0), "", handler, address(0), 0, payable(address(0))));
        return ISafe(factory.createProxyWithNonce(singleton, init, salt));
    }

    function _sign(ISafe safe, uint256[] memory keys, address to, uint256 value, bytes memory data) internal view returns (bytes memory sigs) {
        bytes32 h = _hash(safe, to, value, data);
        uint256[] memory k = _sortByAddress(keys);
        for (uint256 i = 0; i < k.length; i++) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(k[i], h);
            sigs = abi.encodePacked(sigs, r, s, v);
        }
    }

    function _hash(ISafe safe, address to, uint256 value, bytes memory data) internal view returns (bytes32) {
        (bool ok, bytes memory ret) = address(safe).staticcall(abi.encodeCall(ISafe.getTransactionHash, (to, value, data, uint8(0), uint256(0), uint256(0), uint256(0), address(0), address(0), safe.nonce())));
        require(ok, "getTransactionHash");
        return abi.decode(ret, (bytes32));
    }

    function _sortByAddress(uint256[] memory keys) internal pure returns (uint256[] memory k) {
        k = keys;
        for (uint256 i = 0; i < k.length; i++)
            for (uint256 j = i + 1; j < k.length; j++)
                if (uint160(vm.addr(k[j])) < uint160(vm.addr(k[i]))) (k[i], k[j]) = (k[j], k[i]);
    }

    function _exec(ISafe safe, uint256[] memory keys, address to, uint256 value, bytes memory data) internal returns (bool) {
        return _run(safe, _sign(safe, keys, to, value, data), to, value, data);
    }

    function _execData(bytes memory sigs, address to, uint256 value, bytes memory data) internal pure returns (bytes memory) {
        return abi.encodeCall(ISafe.execTransaction, (to, value, data, uint8(0), uint256(0), uint256(0), uint256(0), address(0), payable(address(0)), sigs));
    }

    function _call(ISafe safe, bytes memory sigs, address to, uint256 value, bytes memory data) internal returns (bool ok, bytes memory ret) {
        (ok, ret) = address(safe).call(_execData(sigs, to, value, data));
    }

    function _run(ISafe safe, bytes memory sigs, address to, uint256 value, bytes memory data) internal returns (bool) {
        (bool ok, bytes memory ret) = _call(safe, sigs, to, value, data);
        require(ok, "execTransaction reverted");
        return abi.decode(ret, (bool));
    }

    function _try(ISafe safe, bytes memory sigs, address to, uint256 value, bytes memory data) internal returns (bool) {
        (bool ok, bytes memory ret) = _call(safe, sigs, to, value, data);
        return ok && abi.decode(ret, (bool));
    }

    function _expectGS(ISafe safe, bytes memory sigs, address to, uint256 value, bytes memory data, string memory code) internal {
        (bool ok, bytes memory ret) = _call(safe, sigs, to, value, data);
        assertFalse(ok, "should revert");
        assertEq(ret, abi.encodeWithSignature("Error(string)", code), code);
    }
}

contract SafeTreasuryTest is SafeBase {
    uint256[] keys;
    address[] owners;
    ISafe safe;
    address constant TO = address(0xCAFE);

    function setUp() public {
        vm.chainId(69797);
        _deploySafeContracts();
        for (uint256 i = 1; i <= 3; i++) {
            keys.push(0xA11CE + i);
            owners.push(vm.addr(0xA11CE + i));
        }
        safe = _createSafe(owners, 2, 1);
        vm.deal(address(safe), 1000 ether);
    }

    function _two() internal view returns (uint256[] memory k) {
        k = new uint256[](2);
        k[0] = keys[0];
        k[1] = keys[2];
    }

    function test_twoOfThreeMovesFunds() public {
        assertTrue(_exec(safe, _two(), TO, 10 ether, ""));
        assertEq(TO.balance, 10 ether);
        assertEq(safe.nonce(), 1);
    }

    function test_oneSignatureIsNotEnough() public {
        uint256[] memory one = new uint256[](1);
        one[0] = keys[1];
        _expectGS(safe, _sign(safe, one, TO, 1 ether, ""), TO, 1 ether, "", "GS020");
    }

    function test_replaySameChainRejected() public {
        bytes memory sigs = _sign(safe, _two(), TO, 5 ether, "");
        assertTrue(_run(safe, sigs, TO, 5 ether, ""));
        _expectGS(safe, sigs, TO, 5 ether, "", "GS026");
        assertEq(TO.balance, 5 ether);
    }

    function testFuzz_crossChainReplayRejected(uint64 otherChain) public {
        vm.assume(otherChain != 69797 && otherChain != 0);
        vm.chainId(otherChain);
        bytes memory sigs = _sign(safe, _two(), TO, 5 ether, "");
        vm.chainId(69797);
        _expectGS(safe, sigs, TO, 5 ether, "", "GS026");
        assertEq(TO.balance, 0);
    }

    function testFuzz_thresholdEnforced(uint8 nRaw, uint8 tRaw, uint16 mask) public {
        uint256 n = bound(nRaw, 1, 9);
        uint256 t = bound(tRaw, 1, n);
        uint256[] memory k = _keys(n);
        ISafe s = _createSafe(_addrs(k), t, uint256(keccak256(abi.encode(n, t, mask))));
        vm.deal(address(s), 1 ether);
        uint256[] memory signers = _pick(k, mask);
        bool ran = _try(s, _sign(s, signers, TO, 1 ether, ""), TO, 1 ether, "");
        assertEq(ran, signers.length >= t, "runs exactly with threshold signatures");
        assertEq(TO.balance, ran ? 1 ether : 0);
    }

    function _keys(uint256 n) internal pure returns (uint256[] memory k) {
        k = new uint256[](n);
        for (uint256 i = 0; i < n; i++) k[i] = 0xB0B0 + i;
    }

    function _addrs(uint256[] memory k) internal pure returns (address[] memory o) {
        o = new address[](k.length);
        for (uint256 i = 0; i < k.length; i++) o[i] = vm.addr(k[i]);
    }

    function _pick(uint256[] memory k, uint16 mask) internal pure returns (uint256[] memory out) {
        uint256 count;
        for (uint256 i = 0; i < k.length; i++) if (mask & (1 << i) != 0) count++;
        out = new uint256[](count);
        uint256 j;
        for (uint256 i = 0; i < k.length; i++) if (mask & (1 << i) != 0) out[j++] = k[i];
    }

    function testFuzz_nonOwnerSignatureRejected(uint256 pk) public {
        pk = bound(pk, 1, 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140);
        vm.assume(!safe.isOwner(vm.addr(pk)));
        uint256[] memory k = new uint256[](2);
        k[0] = keys[0];
        k[1] = pk;
        assertFalse(_try(safe, _sign(safe, k, TO, 1 ether, ""), TO, 1 ether, ""));
    }

    function test_settingsOnlyThroughTheSafe() public {
        vm.expectRevert(bytes("GS031"));
        safe.addOwnerWithThreshold(address(0xBAD), 1);
        vm.expectRevert(bytes("GS031"));
        safe.changeThreshold(1);
        assertTrue(_exec(safe, _two(), address(safe), 0, abi.encodeCall(ISafe.addOwnerWithThreshold, (address(0x0A0A), 3))));
        assertEq(safe.getOwners().length, 4);
        assertEq(safe.getThreshold(), 3);
        _expectGS(safe, _sign(safe, _two(), TO, 1 ether, ""), TO, 1 ether, "", "GS020");
    }

    function test_singletonIsLocked() public {
        vm.expectRevert(bytes("GS200"));
        ISafe(singleton).setup(owners, 1, address(0), "", handler, address(0), 0, payable(address(0)));
    }
}

contract SafeHandler is SafeBase {
    ISafe public safe;
    uint256[] public keys;
    uint256 public successes;
    uint256 public moved;
    uint256 public violations;

    constructor(ISafe s, uint256[] memory k) {
        safe = s;
        keys = k;
    }

    function _subset(uint8 mask) internal view returns (uint256[] memory out, uint256 owned) {
        uint256 n;
        for (uint256 i = 0; i < keys.length; i++) if (mask & (1 << i) != 0) n++;
        out = new uint256[](n);
        uint256 j;
        for (uint256 i = 0; i < keys.length; i++)
            if (mask & (1 << i) != 0) {
                out[j++] = keys[i];
                if (safe.isOwner(vm.addr(keys[i]))) owned++;
            }
    }

    function transfer(uint8 mask, uint64 amount) external {
        (uint256[] memory k, uint256 owned) = _subset(mask);
        uint256 v = bound(amount, 0, address(safe).balance);
        uint256 thr = safe.getThreshold();
        if (_try(safe, _sign(safe, k, address(0xD00D), v, ""), address(0xD00D), v, "")) {
            successes++;
            moved += v;
            if (owned < thr) violations++;
        }
    }

    function changeThreshold(uint8 mask, uint8 t) external {
        (uint256[] memory k, uint256 owned) = _subset(mask);
        uint256 thr = bound(t, 1, safe.getOwners().length);
        uint256 before = safe.getThreshold();
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (thr));
        if (_try(safe, _sign(safe, k, address(safe), 0, data), address(safe), 0, data)) {
            successes++;
            if (owned < before) violations++;
        }
    }

    function direct(uint8 t) external {
        try safe.changeThreshold(bound(t, 1, 5)) {
            violations++;
        } catch {}
    }
}

contract SafeTreasuryInvariantTest is SafeBase {
    ISafe safe;
    SafeHandler h;
    uint256 constant START = 1_000_000 ether;

    function setUp() public {
        _deploySafeContracts();
        uint256[] memory k = new uint256[](5);
        address[] memory o = new address[](3);
        for (uint256 i = 0; i < 5; i++) k[i] = 0xC0DE + i;
        for (uint256 i = 0; i < 3; i++) o[i] = vm.addr(k[i]);
        safe = _createSafe(o, 2, 7);
        vm.deal(address(safe), START);
        h = new SafeHandler(safe, k);
        targetContract(address(h));
    }

    function invariant_onlyWithThresholdSignatures() public view {
        assertEq(h.violations(), 0);
    }

    function invariant_booksBalance() public view {
        assertEq(address(safe).balance, START - h.moved());
        assertEq(address(0xD00D).balance, h.moved());
        assertEq(safe.nonce(), h.successes(), "one nonce per executed transaction");
    }

    function invariant_thresholdWithinOwners() public view {
        uint256 t = safe.getThreshold();
        assertGe(t, 1);
        assertLe(t, safe.getOwners().length);
        assertEq(safe.getOwners().length, 3);
    }
}
