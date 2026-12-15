# Security policy

## Reporting a vulnerability

Please report security issues privately, through GitHub's private vulnerability reporting for this repository
(**Security** tab, **Report a vulnerability**). Do not open a public issue, pull request or discussion about it.

Please include:

- the component (node and which patch, a contract and its address, the release packages);
- the network (Mainnet 69797 or Testnet 69798) and, where it applies, block numbers or transaction hashes;
- steps to reproduce, and what an attacker gains;
- whether the issue is already public or known to others.

Test only on the Testnet or on a local chain. Do not attack the Mainnet, other people's funds or the public RPC
endpoints, and do not access data that is not yours.

You will receive an answer in the report itself. Fixes to the node are shipped as a scheduled release that every
validator installs; we publish the advisory once the fix is live.

There is no bug bounty programme at this time.

## Supported versions

| Component | Supported |
| --- | --- |
| Node: 1.4.0 (Linux amd64 sha256 `2325a56a…2db85`) | yes, the version running on the Testnet (required there from block 642,000) |
| Node: 1.3.1 (Linux amd64 sha256 `415a5983…515b`) | yes, the version running on the Mainnet; on the Testnet it stops at the private vault |
| Node: 1.3.0 | follows the Mainnet; please update to 1.3.1 |
| Node: releases before 1.3.0 | no: they stop at the allocation change (Mainnet block 520,000, Testnet block 612,800) |
| OysBio Wallet, the explorer and the apps, oys.bio | reported here |
| `@oysbio/sdk` | reported in its own repository, [OYSBIOCHAIN/OYS-BIO-SDK](https://github.com/OYSBIOCHAIN/OYS-BIO-SDK) |
| Contracts | the deployed versions listed in `chain/<network>/contracts.json` |

## Security reviews

Every change goes through an internal security review; a summary of the current revision is published at
[oys.bio/security](https://oys.bio/security). The internal review is not an independent audit. Independent reviews of
the consensus patches, the EVM extension, the vesting contract, and the release contract with its price reserve are
required before Network Launch and will be published here when they are done.

## Finality

Treat a transaction as final only when its block is **safe** (`eth_getBlockByNumber("safe", false)`). The latest
block can still be replaced by a competing block of the same height.
