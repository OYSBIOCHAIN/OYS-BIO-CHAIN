// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {OysBioRemoteDeposits, RemoteTerms, AcrossQuote, IAcrossSpokePool, IRemoteWarp} from "../../src/intents/OysBioRemoteDeposits.sol";

interface ISpokePoolCount {
    function numberOfDeposits() external view returns (uint32);
}

/// @notice A dry run against the real Across SpokePool of a chain, never deployed: bridge/mainnet/check-across.mjs sends
/// its creation code in an eth_call (with a balance override for the caller). The constructor deploys the factory, pays
/// msg.value to the deposit address of Across terms and executes it with a live Across quote; it completes only if the
/// real SpokePool took exactly one deposit, so the call returns code on success and the revert reason otherwise.
contract RemoteDepositProbe {
    constructor(
        IAcrossSpokePool spokePool,
        address recipient,
        address outputToken,
        uint256 destinationChainId,
        AcrossQuote memory q
    ) payable {
        OysBioRemoteDeposits f = new OysBioRemoteDeposits(spokePool, IRemoteWarp(address(0)), 0);
        RemoteTerms memory t = RemoteTerms({
            action: 0,
            minAmountIn: msg.value,
            destinationChainId: destinationChainId,
            recipient: recipient,
            outputToken: outputToken,
            minAmountOut: q.outputAmount,
            refundTo: recipient,
            deadline: block.timestamp + 3600,
            quoteId: keccak256("probe")
        });
        address dep = f.addressOf(t);
        (bool ok, ) = payable(dep).call{value: msg.value}("");
        require(ok, "probe: payment failed");
        uint32 before = ISpokePoolCount(address(spokePool)).numberOfDeposits();
        f.execute(t, q);
        require(ISpokePoolCount(address(spokePool)).numberOfDeposits() == before + 1, "probe: no deposit");
        require(dep.balance == 0, "probe: ETH left");
    }

}
