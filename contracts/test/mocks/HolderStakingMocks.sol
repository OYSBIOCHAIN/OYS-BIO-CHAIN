// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

interface IHolderStaking {
    function stake(uint256 plan) external payable returns (uint256);
    function unstake(uint256 id) external returns (uint256);
    function claim(uint256 id) external returns (uint256);
}

/// @dev A staker contract that tries to re-enter unstake or claim while it is being paid.
contract HolderStakingReentrant {
    IHolderStaking public immutable s;
    uint256 public attempts;
    bool public reentered;

    constructor(IHolderStaking s_) {
        s = s_;
    }

    function stake(uint256 plan) external payable {
        s.stake{value: msg.value}(plan);
    }

    function unstake(uint256 id) external {
        s.unstake(id);
    }

    function claim(uint256 id) external {
        s.claim(id);
    }

    receive() external payable {
        if (attempts == 0) {
            attempts = 1;
            try s.unstake(0) {
                reentered = true;
            } catch {}
            try s.claim(0) {
                reentered = true;
            } catch {}
        }
    }
}
