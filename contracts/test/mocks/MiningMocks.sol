// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

interface IOysBioMining {
    function submit(uint256 e, address beneficiary, address feeRecipient, uint16 feeBps, uint256 nonce) external returns (uint256);
}

/// Beneficiary that tries to submit again while it is being paid.
contract MiningReentrant {
    IOysBioMining public immutable mining;
    uint256 public e;
    uint256 public nonce;
    bool public reentered;
    bytes4 public lastError;
    uint256 public received;

    constructor(IOysBioMining mining_) {
        mining = mining_;
    }

    function arm(uint256 e_, uint256 nonce_) external {
        e = e_;
        nonce = nonce_;
    }

    receive() external payable {
        received += msg.value;
        try mining.submit(e, address(this), address(0), 0, nonce) {
            reentered = true;
        } catch (bytes memory err) {
            lastError = bytes4(err);
        }
    }
}
