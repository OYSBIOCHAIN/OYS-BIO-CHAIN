// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {OysBioGrantVesting} from "oysbio/OysBioGrantVesting.sol";

contract GrantVestingTest is Test {
    address constant G = address(0x6A);
    address constant B = address(0xB0B);

    function _times(uint256 n, uint256 start, uint256 step) internal pure returns (uint256[] memory t) {
        t = new uint256[](n);
        for (uint256 i = 0; i < n; i++) t[i] = start + (i + 1) * step;
    }

    function _model(uint256[] memory t, uint256 total, uint256 time) internal pure returns (uint256) {
        uint256 passed;
        for (uint256 i = 0; i < t.length; i++) if (t[i] <= time) passed++;
        return passed == t.length ? total : total * passed / t.length;
    }

    /// Whatever the dates, amount, release time and revoke time: the beneficiary ends with exactly what the schedule
    /// had made due at the revoke, the grantor with exactly the rest, and nothing stays in the contract.
    function testFuzz_revokeSplitsExactly(uint8 nRaw, uint96 totalRaw, uint32 stepRaw, uint64 relRaw, uint64 revRaw) public {
        uint256 n = bound(nRaw, 1, 120);
        uint256 total = bound(totalRaw, 1, 1e27);
        uint256 step = bound(stepRaw, 1, 400 days);
        uint256 start = block.timestamp;
        uint256[] memory t = _times(n, start, step);
        uint256 end = t[n - 1] + step;
        uint256 revokeAt = start + bound(revRaw, 0, end - start);
        uint256 releaseAt = start + bound(relRaw, 0, revokeAt - start);

        OysBioGrantVesting v = new OysBioGrantVesting{value: total}(G, B, t);
        vm.warp(releaseAt);
        if (v.releasable() > 0) v.release();
        assertEq(B.balance, _model(t, total, releaseAt), "release before the revoke follows the schedule");

        vm.warp(revokeAt);
        vm.prank(G);
        uint256 returned = v.revoke();
        uint256 due = _model(t, total, revokeAt);
        assertEq(returned, total - due, "the grantor gets exactly the part not yet due");
        assertEq(G.balance, total - due);
        assertEq(v.total(), due);

        vm.warp(end + 365 days);
        if (v.releasable() > 0) v.release();
        assertEq(B.balance, due, "the beneficiary gets every part that was due, and no more");
        assertEq(address(v).balance, 0, "nothing stays behind");
    }

    function testFuzz_onlyTheGrantorRevokesAndOnlyOnce(address caller) public {
        vm.assume(caller != G);
        OysBioGrantVesting v = new OysBioGrantVesting{value: 1 ether}(G, B, _times(3, block.timestamp, 30 days));
        vm.prank(caller);
        vm.expectRevert(OysBioGrantVesting.NotGrantor.selector);
        v.revoke();
        vm.prank(G);
        v.revoke();
        vm.prank(G);
        vm.expectRevert(OysBioGrantVesting.AlreadyRevoked.selector);
        v.revoke();
    }

    function testFuzz_onlyTheBeneficiaryProposesAndOnlyTheGrantorConfirms(address caller, address next) public {
        vm.assume(caller != B && caller != G && next != address(0));
        OysBioGrantVesting v = new OysBioGrantVesting{value: 1 ether}(G, B, _times(2, block.timestamp, 1 days));
        vm.prank(caller);
        vm.expectRevert(OysBioGrantVesting.NotBeneficiary.selector);
        v.proposeBeneficiary(next);
        vm.prank(B);
        v.proposeBeneficiary(next);
        vm.prank(caller);
        vm.expectRevert(OysBioGrantVesting.NotGrantor.selector);
        v.confirmBeneficiary(next);
        vm.prank(G);
        v.confirmBeneficiary(next);
        assertEq(v.beneficiary(), next);
    }

    function testFuzz_theGrantorConfirmsOnlyTheProposedAddress(address proposed, address other) public {
        vm.assume(proposed != address(0) && other != proposed);
        OysBioGrantVesting v = new OysBioGrantVesting{value: 1 ether}(G, B, _times(2, block.timestamp, 1 days));
        vm.prank(B);
        v.proposeBeneficiary(proposed);
        vm.prank(G);
        vm.expectRevert(OysBioGrantVesting.WrongPendingBeneficiary.selector);
        v.confirmBeneficiary(other);
        assertEq(v.beneficiary(), B);
    }

    /// recoverExcess: refused before the revoke; afterwards it returns only OYS beyond what the beneficiary can claim.
    function testFuzz_recoverExcessOnlyTakesTheExcess(uint96 extraRaw) public {
        uint256 extra = bound(extraRaw, 1, 1e24);
        uint256[] memory t = _times(4, block.timestamp, 10 days);
        OysBioGrantVesting v = new OysBioGrantVesting{value: 4 ether}(G, B, t);
        vm.expectRevert(OysBioGrantVesting.NotRevoked.selector);
        v.recoverExcess();
        vm.warp(t[1]);
        vm.prank(G);
        v.revoke();
        vm.deal(address(v), address(v).balance + extra); // forced in (SELFDESTRUCT or a block reward)
        uint256 g0 = G.balance;
        assertEq(v.recoverExcess(), extra);
        assertEq(G.balance, g0 + extra);
        v.release();
        assertEq(B.balance, 2 ether, "the beneficiary still gets the two parts that were due");
        assertEq(address(v).balance, 0);
    }

    /// Example: 90,000 OYS in 12 monthly parts from the month after Network Launch (1 July 2027).
    function test_monthlyGrantSchedule() public {
        uint256[] memory t = new uint256[](12);
        uint256[12] memory dates = [
            uint256(1817078400), 1819756800, 1822348800, 1825027200, 1827619200, 1830297600,
            1832976000, 1835481600, 1838160000, 1840752000, 1843430400, 1846022400
        ];
        for (uint256 i = 0; i < 12; i++) t[i] = dates[i];
        OysBioGrantVesting v = new OysBioGrantVesting{value: 90_000 ether}(G, B, t);
        vm.warp(1817078400 - 1);
        assertEq(v.releasable(), 0, "nothing before 1 August 2027");
        vm.warp(1817078400);
        assertEq(v.releasable(), 7_500 ether, "7,500 OYS on 1 August 2027");
        vm.warp(1843430400);
        assertEq(v.releasable(), 82_500 ether, "11 parts on 1 June 2028");
        vm.warp(1846022400);
        assertEq(v.releasable(), 90_000 ether, "all of it on 1 July 2028");
    }
}
