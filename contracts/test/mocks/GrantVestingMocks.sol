// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

interface IGrantVesting {
    function revoke() external returns (uint256);
    function recoverExcess() external returns (uint256);
    function confirmBeneficiary(address next) external;
}

/// Sends its value to `to` without calling it (SELFDESTRUCT under the paris rules of OysBio Chain).
contract ForceSend {
    constructor(address payable to) payable {
        selfdestruct(to);
    }
}

/// A grantor contract that refuses OYS, to show that a failed payout leaves the grant unchanged.
contract RejectingGrantor {
    bool public accept;

    function setAccept(bool a) external {
        accept = a;
    }

    function revokeOn(address v) external returns (uint256) {
        return IGrantVesting(v).revoke();
    }

    function recoverOn(address v) external returns (uint256) {
        return IGrantVesting(v).recoverExcess();
    }

    function confirmOn(address v, address next) external {
        IGrantVesting(v).confirmBeneficiary(next);
    }

    receive() external payable {
        if (!accept) revert("no");
    }
}
