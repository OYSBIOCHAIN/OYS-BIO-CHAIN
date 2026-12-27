# Security policy

## Reporting a vulnerability

Please report security issues privately, in one of these ways:

- Email: [security@oys.bio](mailto:security@oys.bio)
- GitHub's private vulnerability reporting for this repository (**Security** tab, **Report a vulnerability**)

Do not open a public issue, pull request or discussion about it.

Please include:

- the component (node and which patch, a contract and its address, the release packages);
- the network (Mainnet 69797 or Testnet 69798) and, where it applies, block numbers or transaction hashes;
- steps to reproduce, and what an attacker gains;
- whether the issue is already public or known to others.

Test only on the Testnet or on a local chain. Do not attack the Mainnet, other people's funds or the public RPC
endpoints, and do not access data that is not yours.

You will receive an answer by email, or in the report itself on GitHub. Fixes to the node are shipped as a scheduled
release that every validator installs; we publish the advisory once the fix is live.

There is no bug bounty programme at this time.

## Supported versions

| Component | Supported |
| --- | --- |
| Node: 1.6.5 (Linux amd64 sha256 `743b35d1…fe84`) | yes, recommended on both networks: the OysBio nodes run it; same chain rules as 1.6.3 |
| Node: 1.6.3 (Linux amd64 sha256 `f4d27e8d…8eb3`) | yes; validators should update to 1.6.5 for its stricter validator lock |
| Node: 1.6.2 (Linux amd64 sha256 `e09a65b0…5cbb`) | yes, the minimum on the Mainnet: it has the hybrid seal key of the newest Mainnet validator and the hybrid accounts from Mainnet block 840,000; on the Testnet it follows the same chain as 1.6.1 |
| Node: 1.6.1 (Linux amd64 sha256 `526f3bf7…25c0`) | yes on the Testnet (hybrid accounts from Testnet block 920,000); not enough on the Mainnet, where it refuses the blocks sealed by the newest validator key; please update to 1.6.5 there |
| Node: 1.6.0 | no: it does not have the final hybrid account blocks and stops following on the Testnet at block 920,000; on the Mainnet it refuses the blocks sealed by the newest validator key; please update to 1.6.5 |
| Node: 1.4.0 to 1.5.2 | no: on the Mainnet they refuse the blocks sealed by the newest validator key; on the Testnet they stop at the first block with a hybrid transaction (type `0x50`) from block 920,000; please update to 1.6.5 |
| Node: 1.3.0 and 1.3.1 | no: on the Testnet they stop at the private vault (block 642,000); on the Mainnet they refuse the blocks sealed by the newest validator key; please update to 1.6.5 |
| Node: releases before 1.3.0 | no: they stop at the allocation change (Mainnet block 520,000, Testnet block 612,800) |
| OysBio Wallet, the explorer and the apps, oys.bio | reported here |
| `@oysbio/sdk` | reported in its own repository, [OYSBIOCHAIN/OYS-BIO-SDK](https://github.com/OYSBIOCHAIN/OYS-BIO-SDK) |
| Contracts | the deployed versions listed in `chain/<network>/contracts.json` |

## Security reviews

Every change goes through an internal security review; a summary of the current revision is published at
[oys.bio/security](https://oys.bio/security). The node, its patches and the contracts have been audited internally; an
external audit will be commissioned once funding is available.

## Finality

Treat a transaction as final only when its block is **safe** (`eth_getBlockByNumber("safe", false)`). The latest
block can still be replaced by a competing block of the same height.
