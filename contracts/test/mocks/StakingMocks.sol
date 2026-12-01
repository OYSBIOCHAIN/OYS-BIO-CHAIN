// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

interface IOysBioValidatorStaking {
    function register(address signer, string calldata name, uint256 term) external payable;
    function requestExit() external;
    function withdraw() external;
    function claim() external returns (uint256);
}

/// Operator contract that tries to withdraw or claim again while it is being paid.
contract StakingReentrant {
    IOysBioValidatorStaking public immutable staking;
    uint8 public mode; // 1 = withdraw again, 2 = claim again
    bool public reentered;
    bytes4 public lastError;
    uint256 public received;

    constructor(IOysBioValidatorStaking staking_) {
        staking = staking_;
    }

    function register(address signer) external payable {
        staking.register{value: msg.value}(signer, "reentrant", 0);
    }

    function exit() external {
        staking.requestExit();
    }

    function withdrawWith(uint8 m) external {
        mode = m;
        staking.withdraw();
    }

    function claimWith(uint8 m) external {
        mode = m;
        staking.claim();
    }

    receive() external payable {
        received += msg.value;
        if (mode == 0) return;
        uint8 m = mode;
        mode = 0;
        if (m == 1) {
            try staking.withdraw() {
                reentered = true;
            } catch (bytes memory err) {
                lastError = bytes4(err);
            }
        } else {
            try staking.claim() {
                reentered = true;
            } catch (bytes memory err) {
                lastError = bytes4(err);
            }
        }
    }
}
