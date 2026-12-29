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

Never send a private key or a recovery phrase. You do not have to give your name.

The full rules are on [oys.bio/security](https://oys.bio/security#report). In short:

- **Testing.** Use the Testnet wherever you can, and your own accounts. If you reach funds or data of others, stop, take
  no more than the proof needs, and tell us. Do not slow down or stop a service that others use. Keep the finding to
  yourself until it is fixed or we have agreed on a date.
- **Our answer.** A person answers within 3 working days, by email or in the report on GitHub, and you have our view of
  how serious the finding is within 10. After that, news at least every 14 days until it is closed.
- **Publication.** We agree on a date with you: normally when the fix is live, and no later than 90 days after your
  report unless we agree otherwise. With your agreement we name you beside the finding in the public register.
- **Good faith.** Research that follows these rules is welcome. We will not take legal action against you for it and will
  not ask others to. If you are not sure whether something is allowed, ask first. We cannot speak for other companies or
  authorities.

Reports received from 1 January 2027 can earn a reward in $OYS. The amounts, the yearly limit and the conditions are on
[oys.bio/security](https://oys.bio/security#report).

Fixes to the node are shipped as a scheduled release that every validator installs.

## Supported versions

| Component | Supported |
| --- | --- |
| Node: 1.6.6 (Linux amd64 sha256 `531f1018…12fe`) | yes, required on both networks: the OysBio nodes run it |
| Node: 1.6.1 to 1.6.5 | no: they stop at the second allocation change (Mainnet block 957,300, Testnet block 1,056,000), 1.6.1 on the Mainnet earlier; please update to 1.6.6 |
| Node: 1.3.0 to 1.6.0 | no: they stop at a rule that came later (hybrid accounts, the newest validator key, or on the Testnet the private vault); please update to 1.6.6 |
| Node: releases before 1.3.0 | no: they stop at the first allocation change (Mainnet block 520,000, Testnet block 612,800) or earlier |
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
