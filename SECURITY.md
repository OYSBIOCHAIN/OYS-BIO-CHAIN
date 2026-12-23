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
| Node: 1.6.1 (Linux amd64 sha256 `526f3bf7…25c0`) | yes, the version running on both networks; needed for the hybrid accounts from Testnet block 920,000 and Mainnet block 840,000 |
| Node: 1.6.0 | no: it does not have the final hybrid account blocks and stops following there (Testnet block 920,000, Mainnet block 840,000); please update to 1.6.1 |
| Node: 1.4.0 to 1.5.2 | follow both networks until the hybrid account blocks (Testnet 920,000, Mainnet 840,000), then stop at the first block with a hybrid transaction (type `0x50`); please update to 1.6.1 before them |
| Node: 1.3.0 and 1.3.1 | no: on the Testnet they stop at the private vault (block 642,000); on the Mainnet they follow only until the hybrid account block (840,000); please update to 1.6.1 |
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
