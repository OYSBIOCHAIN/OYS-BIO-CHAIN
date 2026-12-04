<p align="center">
  <a href="https://oys.bio"><img src=".github/assets/oys-bio-chain-github-banner.png" alt="OYS BIO CHAIN: the EVM network of OYS. A block every three seconds." width="100%"></a>
</p>

<p align="center">
  <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/actions/workflows/ci.yml"><img src="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases/latest"><img src="https://img.shields.io/github/v/release/OYSBIOCHAIN/OYS-BIO-CHAIN?label=node&color=0c5f5a" alt="Latest node release"></a>
  <img src="https://img.shields.io/badge/chain%20ID-69797-072e2b" alt="Chain ID 69797">
  <a href="https://www.npmjs.com/package/@oysbio/sdk"><img src="https://img.shields.io/npm/v/@oysbio/sdk?label=%40oysbio%2Fsdk&color=0c5f5a" alt="@oysbio/sdk on npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0c5f5a" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://oys.bio"><b>Website</b></a> ·
  <a href="https://explorer.oys.bio"><b>Explorer</b></a> ·
  <a href="https://docs.oys.bio"><b>Docs</b></a> ·
  <a href="https://app.oys.bio"><b>Apps</b></a> ·
  <a href="https://wallet.oys.bio"><b>Wallet</b></a> ·
  <a href="https://status.oys.bio"><b>Status</b></a> ·
  <a href="https://faucet.oys.bio"><b>Testnet faucet</b></a>
</p>

---

**OYS BIO CHAIN** (OysBio Chain) is an EVM-compatible blockchain sealed by a set of approved validators (proof of
authority). Its native coin is **OYS**. A block is sealed every three seconds and becomes final once a quorum of
validators has confirmed it: the **safe** block.

This repository holds what you need to use, check and build on the network: the genesis and settings of both
networks, the system contracts and their tests, the JavaScript SDK, the developer documentation, and every change
made to go-ethereum. Node releases are published under [Releases](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases).

## Networks

| | Mainnet | Testnet |
| --- | --- | --- |
| Chain ID | `69797` (`0x110a5`) | `69798` (`0x110a6`) |
| Coin | OYS, 18 decimals | tOYS, 18 decimals, no value |
| RPC | `https://rpc.oys.bio` | `https://testnet-rpc.oys.bio` |
| WebSocket | `wss://rpc.oys.bio/ws` | `wss://testnet-rpc.oys.bio/ws` |
| Explorer | [explorer.oys.bio](https://explorer.oys.bio) | [explorer-testnet.oys.bio](https://explorer-testnet.oys.bio) |
| Block time | 3 s (about 9 s in fallback mode) | 3 s |
| EVM | London, plus PUSH0, MCOPY, TLOAD and TSTORE from block 57,000 | the same from block 147,100 |
| Gas fees | to the fee vault from block 184,000 | from block 289,000 |

Finality: ask any node for `eth_getBlockByNumber("safe", false)`. Credit a deposit only once its block is safe.

## Quick start

**Add the network to a wallet.** Use "Add to wallet" on the [explorer](https://explorer.oys.bio), or enter the RPC
URL and chain ID above. OysBio Wallet is on the
[Chrome Web Store](https://chromewebstore.google.com/detail/oysbio-wallet/ehlhmoebnkcbjifpooeaalihnacjoodc).

**Use the SDK.**

```bash
npm install @oysbio/sdk viem
```

```js
import { oysbio, waitForSafe } from '@oysbio/sdk';
import { createPublicClient, http } from 'viem';

const client = createPublicClient({ chain: oysbio, transport: http() });
const receipt = await waitForSafe(client, { hash });   // resolves once the transaction is in a safe block
```

More in the [SDK guide](sdk/README.md) and on [docs.oys.bio](https://docs.oys.bio).

**Deploy a contract.** Start from the Foundry template in [`templates/foundry/`](templates/foundry) and follow
[developers/deploy.md](developers/deploy.md). Builds for `paris`, `shanghai` and `cancun` deploy; verify the source on
the explorer's Verify page. Multicall3, the CREATE2 deployer, CreateX, Permit2 and the ERC-4337 EntryPoints are at
their usual addresses.

**Run a node.** Download the package of your network from the
[latest release](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases/latest), check it, then:

```bash
sha256sum -c oysbio-node-<version>-mainnet.SHA256SUMS
./oysbio-node.sh init     # data folder with the genesis block
./oysbio-node.sh start    # full node; Ctrl+C stops it cleanly
./oysbio-node.sh info     # block, safe block and peers
```

The package README covers RPC nodes, Windows, systemd and snapshots. Validators are approved partners voted in by
the existing validators: see [release/README.md](release/README.md).

## What is in this repository

| Folder | Content |
| --- | --- |
| [`chain/`](chain) | Genesis, network settings, validator registry and contract registry of both networks |
| [`contracts/`](contracts) | System contracts (vesting, Multi-Send, timelock governance, mining, staking, claim, fee vault) and OysBio DeFi (the NFT market, and in `vendor/uniswap-v2/` a Uniswap V2 build with three recorded edits), with tests and deploy scripts. Deployed addresses are in `chain/<network>/contracts.json` and verified on the explorer |
| [`sdk/`](sdk) | `@oysbio/sdk` on viem: chain definitions, explorer API client, safe finality, contract verification |
| [`developers/`](developers) | Developer documentation: JSON-RPC, deploying contracts, explorer API, SDK, wallets |
| [`templates/foundry/`](templates/foundry) | A Foundry project to start from: an ERC-20 with permit on OpenZeppelin 5.4 |
| [`examples/`](examples) | A Node.js example and a wallet dApp example |
| [`patches/`](patches) | The OysBio changes to go-ethereum v1.13.15: branding, Clique fallback signing, security fixes, reorg guard, BFT safe quorum, and in `evm-ext/` the EVM extension with its activation schedules |
| [`release/`](release) | The node package for operators, how it is built, and the notes of each release |
| [`miner/`](miner) | The command-line OYS miner |
| [`explorer/web/src/lib/`](explorer/web/src/lib) | Multisig, governance, Multi-Send and mining logic shared by the contract tests, the miner and the SDK |
| [`listing/`](listing) | Chain registry entries |
| [`brand/`](brand) | The OYS BIO CHAIN logo package |
| [`docs/`](docs) | Whitepaper, tokenomics and technical documentation (PDF) |

## Releases and reproducible builds

The networks run node release **1.0.4**. Each release on GitHub carries the binaries for Linux, macOS and Windows,
the operator packages of both networks, `SHA256SUMS` and the full source (`oysbio-source-<version>.tar.gz`), which
rebuilds the binaries byte for byte with the command in the package's `source/BUILD.md`. The
[Release workflow](.github/workflows/release.yml) attaches only files that match their checksums and the sha256
written in [`release/notes/`](release/notes).

The [CI](.github/workflows/ci.yml) rebuilds the node from go-ethereum v1.13.15
(`c5ba367eb6232e3eddd7d6226bfd374449c63164`) and the patches in `patches/` on every push, and fails if the binary
differs from release 1.0.3 with the EVM extension (`f99e9ac8…7eaa`). Check out go-ethereum with
`core.autocrlf=false` so that the patches apply to the same bytes.

## Run the checks

[CI](.github/workflows/ci.yml) runs these on every push and pull request. Node.js 22.13 or later, Go 1.27.4 and
Foundry are needed.

| Part | Commands |
| --- | --- |
| Node | rebuild as above, then `go test ./params/ ./core/vm/... ./core/forkid/ ./consensus/clique/ ./crypto/ecies/ ./eth/protocols/eth/` |
| Contracts (Foundry) | `npm ci` in `contracts/`, then in `contracts/foundry/`: `forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git` and `forge test` |
| Contracts (on a local OysBio chain) | the node binary in `bin/` (`oysbio-linux-amd64`, or `oysbio.exe` on Windows), `npm ci` in the root and in `contracts/`, then `npm test` in `contracts/` |
| SDK | `npm ci` in the root and in `sdk/`; `node scripts/sync-core.mjs --check` and the offline tests in `test/sdk.test.mjs` |
| Foundry template | `forge install` and `forge test` in `templates/foundry/` |

## Security

Every change goes through an internal security review (revision 9.7 of 4 December 2026; a summary is on
[oys.bio/security](https://oys.bio/security)). It is not an independent audit. An independent review of the
consensus patches, the EVM extension and the vesting contract is required before Network Launch. OysBio DeFi (the
token exchange and the NFT market) runs on the Mainnet since 29 November 2026 on that internal review; its
independent audit is still to come. The bridge to Sepolia runs on the Testnet only, with test funds.

To report a vulnerability, follow [SECURITY.md](SECURITY.md) and use private vulnerability reporting on this
repository (Security tab, "Report a vulnerability"). Please do not open a public issue for it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Changes per release are in
[CHANGELOG.md](CHANGELOG.md).

## License

The OysBio code in this repository is under the [MIT licence](LICENSE). The patches in `patches/` are changes to
go-ethereum and keep its licences (LGPL-3.0 for the library, GPL-3.0 for the command-line programs); the Safe 1.4.1
contracts in `contracts/vendor/safe-1.4.1/` keep the LGPL-3.0, and the Uniswap V2 build in
`contracts/vendor/uniswap-v2/` keeps the GPL-3.0-or-later. The OYS BIO CHAIN name and logo are trademarks and are
not covered by the MIT licence.
