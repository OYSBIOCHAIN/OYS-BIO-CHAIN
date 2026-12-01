// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {OysBioIntents} from "oysbio/intents/OysBioIntents.sol";

contract IntentsToken is ERC20 {
    constructor(string memory s) ERC20(s, s) {
        _mint(msg.sender, 1e30);
    }
}

/// Random deposits, withdrawals, transfers and signed swaps between random accounts. After every step, for every
/// token, the ledger owes exactly what the contract holds.
contract IntentsHandler is Test {
    OysBioIntents public v;
    IntentsToken public a;
    IntentsToken public b;
    uint256[4] public keys;
    address[4] public actors;
    uint256 private nonce = 1;
    uint256 public swaps;

    constructor(OysBioIntents v_) {
        v = v_;
        a = new IntentsToken("tUSD");
        b = new IntentsToken("brETH");
        for (uint256 i; i < 4; i++) {
            keys[i] = 0xA11CE + i;
            actors[i] = vm.addr(keys[i]);
            a.transfer(actors[i], 1e24);
            b.transfer(actors[i], 1e24);
            vm.deal(actors[i], 1e24);
        }
    }

    function _tok(uint256 s) internal view returns (address) {
        s = s % 3;
        return s == 0 ? address(a) : s == 1 ? address(b) : address(0);
    }

    function deposit(uint256 who, uint256 tok, uint256 amount) external {
        address actor = actors[who % 4];
        address t = _tok(tok);
        amount = bound(amount, 1, 1e21);
        vm.startPrank(actor);
        if (t == address(0)) {
            v.depositNative{value: amount}(actor);
        } else {
            IntentsToken(t).approve(address(v), amount);
            v.deposit(t, amount, actor);
        }
        vm.stopPrank();
    }

    function withdraw(uint256 who, uint256 tok, uint256 amount, uint256 to) external {
        address actor = actors[who % 4];
        address t = _tok(tok);
        uint256 bal = v.balanceOf(actor, t);
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        vm.prank(actor);
        v.withdraw(OysBioIntents.Withdrawal(t, amount, actors[to % 4], 0, bytes32(0)));
    }

    function _signed(uint256 i, OysBioIntents.Payload memory p) internal view returns (OysBioIntents.Signed memory s) {
        (uint8 vv, bytes32 r, bytes32 ss) = vm.sign(keys[i], v.hashPayload(p));
        s = OysBioIntents.Signed(p, abi.encodePacked(r, ss, vv));
    }

    function _empty(address signer, uint256 n) internal view returns (OysBioIntents.Payload memory p) {
        p.signer = signer;
        p.nonce = n;
        p.deadline = block.timestamp + 1 hours;
    }

    function swap(uint256 x, uint256 y, uint256 ta, uint256 tb, uint256 amountA, uint256 amountB) external {
        uint256 i = x % 4;
        uint256 j = y % 4;
        if (i == j) j = (j + 1) % 4;
        address tokA = _tok(ta);
        address tokB = _tok(tb);
        if (tokA == tokB) return;
        uint256 balA = v.balanceOf(actors[i], tokA);
        uint256 balB = v.balanceOf(actors[j], tokB);
        if (balA == 0 || balB == 0) return;
        amountA = bound(amountA, 1, balA);
        amountB = bound(amountB, 1, balB);
        OysBioIntents.Payload memory pi = _empty(actors[i], nonce++);
        pi.give = new OysBioIntents.Amount[](1);
        pi.give[0] = OysBioIntents.Amount(tokA, amountA);
        pi.take = new OysBioIntents.Amount[](1);
        pi.take[0] = OysBioIntents.Amount(tokB, amountB);
        OysBioIntents.Payload memory pj = _empty(actors[j], nonce++);
        pj.give = new OysBioIntents.Amount[](1);
        pj.give[0] = OysBioIntents.Amount(tokB, amountB);
        pj.take = new OysBioIntents.Amount[](1);
        pj.take[0] = OysBioIntents.Amount(tokA, amountA);
        OysBioIntents.Signed[] memory batch = new OysBioIntents.Signed[](2);
        batch[0] = _signed(i, pi);
        batch[1] = _signed(j, pj);
        uint256 ai0 = v.balanceOf(actors[i], tokA);
        uint256 bj0 = v.balanceOf(actors[j], tokB);
        v.executeIntents(batch);
        assertEq(ai0 - v.balanceOf(actors[i], tokA), amountA);
        assertEq(bj0 - v.balanceOf(actors[j], tokB), amountB);
        swaps++;
    }

    function transfer(uint256 x, uint256 y, uint256 tok, uint256 amount) external {
        uint256 i = x % 4;
        address t = _tok(tok);
        uint256 bal = v.balanceOf(actors[i], t);
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        OysBioIntents.Payload memory p = _empty(actors[i], nonce++);
        p.transfers = new OysBioIntents.Transfer[](1);
        p.transfers[0] = OysBioIntents.Transfer(actors[y % 4], t, amount);
        OysBioIntents.Signed[] memory batch = new OysBioIntents.Signed[](1);
        batch[0] = _signed(i, p);
        v.executeIntents(batch);
    }

    function owed(address t) external view returns (uint256 sum) {
        for (uint256 i; i < 4; i++) sum += v.balanceOf(actors[i], t);
    }
}

contract IntentsTest is Test {
    OysBioIntents v;
    IntentsToken a;
    IntentsToken b;
    IntentsHandler h;

    function setUp() public {
        v = new OysBioIntents();
        a = new IntentsToken("tUSD");
        b = new IntentsToken("brETH");
        h = new IntentsHandler(v);
        targetContract(address(h));
        bytes4[] memory sel = new bytes4[](4);
        sel[0] = IntentsHandler.deposit.selector;
        sel[1] = IntentsHandler.withdraw.selector;
        sel[2] = IntentsHandler.swap.selector;
        sel[3] = IntentsHandler.transfer.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
    }

    /// the ledger owes exactly what the contract holds, for every token
    function invariant_ledgerEqualsHoldings() public view {
        assertEq(h.owed(address(h.a())), h.a().balanceOf(address(v)), "token a");
        assertEq(h.owed(address(h.b())), h.b().balanceOf(address(v)), "token b");
        assertEq(h.owed(address(0)), address(v).balance, "native");
    }

    function _fundLedger(uint256 key, IntentsToken t, uint256 amount) internal returns (address who) {
        who = vm.addr(key);
        t.transfer(who, amount);
        vm.startPrank(who);
        t.approve(address(v), amount);
        v.deposit(address(t), amount, who);
        vm.stopPrank();
    }

    function _swapPayload(address signer, address give, uint256 g, address take, uint256 t)
        internal
        view
        returns (OysBioIntents.Payload memory p)
    {
        p.signer = signer;
        p.nonce = 1;
        p.deadline = block.timestamp + 1;
        p.give = new OysBioIntents.Amount[](1);
        p.give[0] = OysBioIntents.Amount(give, g);
        p.take = new OysBioIntents.Amount[](1);
        p.take[0] = OysBioIntents.Amount(take, t);
    }

    function _sign(uint256 key, OysBioIntents.Payload memory p) internal view returns (OysBioIntents.Signed memory) {
        (uint8 vv, bytes32 r, bytes32 ss) = vm.sign(key, v.hashPayload(p));
        return OysBioIntents.Signed(p, abi.encodePacked(r, ss, vv));
    }

    /// any batch whose diffs do not cancel out is refused, whatever the amounts
    function testFuzz_unbalancedRefused(uint256 x, uint256 y, uint256 skew) public {
        x = bound(x, 2, 1e20);
        y = bound(y, 2, 1e20);
        skew = bound(skew, 1, x - 1);
        address u = _fundLedger(0xBEEF, a, x);
        address s = _fundLedger(0xCAFE, b, y);
        OysBioIntents.Signed[] memory batch = new OysBioIntents.Signed[](2);
        batch[0] = _sign(0xBEEF, _swapPayload(u, address(a), x, address(b), y));
        // the solver takes less than the user gives: token a does not balance
        batch[1] = _sign(0xCAFE, _swapPayload(s, address(b), y, address(a), x - skew));
        vm.expectRevert(abi.encodeWithSelector(OysBioIntents.Unbalanced.selector, address(a)));
        v.executeIntents(batch);
        assertEq(v.balanceOf(u, address(a)), x, "nothing moved");
    }

    /// a balanced swap of any size moves exactly the signed amounts, once
    function testFuzz_balancedSwapExact(uint256 x, uint256 y) public {
        x = bound(x, 1, 1e20);
        y = bound(y, 1, 1e20);
        address u = _fundLedger(0xBEEF, a, x);
        address s = _fundLedger(0xCAFE, b, y);
        OysBioIntents.Signed[] memory batch = new OysBioIntents.Signed[](2);
        batch[0] = _sign(0xBEEF, _swapPayload(u, address(a), x, address(b), y));
        batch[1] = _sign(0xCAFE, _swapPayload(s, address(b), y, address(a), x));
        v.executeIntents(batch);
        assertEq(v.balanceOf(u, address(b)), y);
        assertEq(v.balanceOf(s, address(a)), x);
        assertEq(v.balanceOf(u, address(a)) + v.balanceOf(s, address(b)), 0);
        vm.expectRevert(OysBioIntents.NonceUsed.selector);
        v.executeIntents(batch);
    }

    /// a signature over one payload never authorises a changed copy of it
    function testFuzz_tamperedPayloadRefused(uint256 amount, uint256 more) public {
        amount = bound(amount, 1, 1e20);
        more = bound(more, 1, 1e20);
        uint256 ku = 0xD00D;
        address u = vm.addr(ku);
        a.transfer(u, amount + more);
        vm.startPrank(u);
        a.approve(address(v), amount + more);
        v.deposit(address(a), amount + more, u);
        vm.stopPrank();
        OysBioIntents.Payload memory p;
        p.signer = u;
        p.nonce = 7;
        p.deadline = block.timestamp + 1;
        p.transfers = new OysBioIntents.Transfer[](1);
        p.transfers[0] = OysBioIntents.Transfer(address(0xB0B), address(a), amount);
        (uint8 vv, bytes32 r, bytes32 ss) = vm.sign(ku, v.hashPayload(p));
        p.transfers[0].amount = amount + more;
        OysBioIntents.Signed[] memory batch = new OysBioIntents.Signed[](1);
        batch[0] = OysBioIntents.Signed(p, abi.encodePacked(r, ss, vv));
        vm.expectRevert(OysBioIntents.BadSignature.selector);
        v.executeIntents(batch);
    }
}
