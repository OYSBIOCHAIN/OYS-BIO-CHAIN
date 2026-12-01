# OysBio system contracts

Solidity contracts that run the OysBio programs on OysBio Chain. Every contract deployed on Mainnet or Testnet is
listed with its address in `chain/<network>/contracts.json` and verified (exact match) on the explorer.

| Contract | What it does |
| --- | --- |
| `src/OysBioVesting.sol` | Holds the OYS of one allocation and releases it in equal parts on fixed dates to one recipient (the allocation's Safe). No owner, admin or upgrade; anyone may call `release()`, the coins always go to the recipient. On Mainnet it is part of the genesis block |
| `src/OysBioTimelock.sol` | OpenZeppelin 5.4.0 `TimelockController` with a 48-hour delay, unchanged in logic. Treasury and ecosystem funds move only after a public 48-hour wait |
| `src/OysBioMultiSender.sol`, `src/OysBioMultiSenderV2.sol` | Send OYS or an ERC-20 token from one wallet to many addresses in one transaction. All or nothing; no owner, admin or withdraw function; the contract never holds funds. V2 adds an emergency pause that only the guardian Safe can use |
| `src/OysBioClaim.sol` | Claim contract for sale allocations: each buyer claims on the vesting dates of the round |
| `src/OysBioMining.sol`, `src/OysBioBoosterShop.sol` | Proof-of-work mining of OYS from a fixed pool, and boosters that raise only the buyer's own mining rate |
| `src/OysBioValidatorStaking.sol` | Validator bond and rewards: an operator bonds at least 1,000,000 OYS for a fixed term and earns the term's rate while it seals blocks |
| `src/OysBioHolderStaking.sol` | Stake & earn for holders: fixed plans with a rate per term, paid from a separate reward pool |
| `src/OysBioNFTMarket.sol` | The NFT market of OysBio DeFi: fixed-price ERC-721 sales for the native coin. The NFT stays with the seller until it is sold; a sale completes only if the buyer owns the NFT afterwards; only an approval of that single NFT counts. Fee at most 5%, creator royalty (ERC-2981) at most 10%, two-step admin, pause |
| `src/studio/` | Templates that OysBio Studio deploys from the user's own wallet: token, NFT collection, token lock |
| `src/testnet/OysBioTestAsset.sol` | Test tokens for the Testnet faucet; refuses to deploy on the Mainnet chain ID |
| `vendor/safe-1.4.1/` | The unmodified Safe 1.4.1 contracts (from `@safe-global/safe-contracts@1.4.1`, integrity checked) with their original compiler input; runtime code identical to the canonical Safe deployments (`PROVENANCE.json`) |
| `vendor/uniswap-v2/` | The token exchange of OysBio DeFi: Uniswap V2 (core 1.0.1, periphery 1.1.0-beta.0) with three recorded edits (pool token name, WOYS, init code hash), its compiler inputs and the comparison with the published bytecode (`PROVENANCE.json`). GPL-3.0-or-later |

All OysBio contracts are compiled with solc 0.8.38, optimizer 200 runs, EVM version `paris`. The Uniswap V2 build keeps
its own compilers (solc 0.5.16 and 0.6.6, optimizer 999,999 runs, `istanbul`).

## Tests

Foundry suite (fuzzing, invariants, reentrancy) for vesting, Multi-Send, the Safe treasury, timelock governance,
mining, staking, the NFT market, Studio and standard tokens:

```bash
cd contracts && npm ci
cd foundry
forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git
forge test
```

Integration tests on a real OysBio node (a temporary local chain). They need the node binary at
`bin/oysbio-linux-amd64` (Linux) or `bin/oysbio.exe` (Windows) in the repository root; build it from `patches/` as
described in the top-level README. They also import the shared libraries in `explorer/web/src/lib/`, whose `viem`
is installed by `npm ci` in the repository root:

```bash
npm ci
cd contracts && npm ci && npm test
```

Mutation testing (`cd foundry && node mutation.mjs`, `mutation-programs.mjs`, `mutation-market.mjs`) inserts known
bugs into the contracts and checks that the tests catch every one of them.

## Deploying

The scripts in `scripts/` deploy and verify on the Testnet (`--network testnet`). They read the deployer key from
`keys/<network>/`, which is never part of this repository. Deploying on the Mainnet is refused unless an explicit
approval flag and `OYSBIO_MAINNET_DEPLOY=yes` are given.

## Security status

The contracts went through an internal security review with fuzzing, invariant and mutation tests (summary on
[oys.bio/security](https://oys.bio/security)). That is not an independent audit. An independent audit of the vesting
contract is required before the token generation event; mining, validator staking and Stake & earn open on the
Mainnet only after an independent audit and a legal opinion. OysBio DeFi (the exchange and the NFT market) runs on the
Mainnet since 29 November 2026 on the internal review; its independent audit is still to come.
