<p align="center">
  <a href="https://oys.bio"><img src=".github/assets/oys-bio-chain-github-banner.png" alt="OYS BIO CHAIN: the EVM network of OYS. A block every three seconds." width="100%"></a>
</p>

<p align="center">
  <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases/latest"><img src=".github/assets/pill-download.png" alt="Download the node" height="40"></a>&nbsp;
  <a href="https://explorer.oys.bio"><img src=".github/assets/pill-explorer.png" alt="Explorer" height="40"></a>&nbsp;
  <a href="https://docs.oys.bio"><img src=".github/assets/pill-docs.png" alt="Docs" height="40"></a>&nbsp;
  <a href="https://wallet.oys.bio"><img src=".github/assets/pill-wallet.png" alt="Wallet" height="40"></a>&nbsp;
  <a href="https://app.oys.bio"><img src=".github/assets/pill-apps.png" alt="Apps" height="40"></a>&nbsp;
  <a href="https://status.oys.bio"><img src=".github/assets/pill-status.png" alt="Status" height="40"></a>
</p>

<p align="center">
  <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/actions/workflows/ci.yml"><img src="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases/latest"><img src="https://img.shields.io/github/v/release/OYSBIOCHAIN/OYS-BIO-CHAIN?label=node&color=0c5f5a" alt="Latest node release"></a>
  <img src="https://img.shields.io/badge/chain%20ID-69797-072e2b" alt="Chain ID 69797">
  <a href="https://www.npmjs.com/package/@oysbio/sdk"><img src="https://img.shields.io/npm/v/@oysbio/sdk?label=%40oysbio%2Fsdk&color=0c5f5a" alt="@oysbio/sdk on npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0c5f5a" alt="License: MIT"></a>
</p>

<br>

**OYS BIO CHAIN** is an EVM-compatible blockchain sealed by a set of approved validators (proof of authority). Its
native coin is **OYS**. A block is sealed every three seconds and becomes final once a quorum of validators has
confirmed it: the **safe** block.

This repository publishes the node releases and everything that lets anyone check the network: the genesis and
settings of both networks, the source of the official contracts, and every change made to go-ethereum.

> [!TIP]
> Building an app? Start on [docs.oys.bio](https://docs.oys.bio) and with the SDK: `npm install @oysbio/sdk viem`
> ([source](https://github.com/OYSBIOCHAIN/OYS-BIO-SDK)).

## Networks

| | Mainnet | Testnet |
| :-- | :-- | :-- |
| **Chain ID** | `69797` (`0x110a5`) | `69798` (`0x110a6`) |
| **Coin** | OYS, 18 decimals | tOYS, 18 decimals, no value |
| **RPC** | `https://rpc.oys.bio` | `https://testnet-rpc.oys.bio` |
| **WebSocket** | `wss://rpc.oys.bio/ws` | `wss://testnet-rpc.oys.bio/ws` |
| **Explorer** | [explorer.oys.bio](https://explorer.oys.bio) | [explorer-testnet.oys.bio](https://explorer-testnet.oys.bio) |
| **Block time** | 3 s (about 9 s in fallback mode) | 3 s |
| **EVM** | London, plus PUSH0, MCOPY, TLOAD and TSTORE from block 57,000 | the same from block 147,100 |
| **Gas fees** | to the fee vault from block 184,000 | from block 289,000 |
| **Test coins** | — | [faucet.oys.bio](https://faucet.oys.bio) |

## How a block becomes final

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#0c5f5a", "primaryTextColor": "#f3f7ee", "primaryBorderColor": "#072e2b", "lineColor": "#687c74", "edgeLabelBackground": "#f3f7ee", "tertiaryTextColor": "#072e2b", "fontSize": "14px"}}}%%
flowchart LR
  T["Transaction"] --> B["Block sealed<br/>every 3 s"]
  B --> Q["Quorum of validators<br/>confirms it"]
  Q --> S["Safe block<br/>final"]
  style S fill:#b9f055,color:#072e2b,stroke:#7fb12c
```

The validators take turns; if one misses its turn, another seals the block after 6 s. Ask any node for
`eth_getBlockByNumber("safe", false)`. Credit a deposit only once its block is safe; the latest
block can still be replaced by a competing block of the same height.

## Quick start

<table>
<tr>
<td width="50%" valign="top">

**Add the network to a wallet**

Use "Add to wallet" on the [explorer](https://explorer.oys.bio), add it from Chainlist ([Mainnet](https://chainlist.org/chain/69797), [Testnet](https://chainlist.org/chain/69798)), or enter the RPC URL and chain ID above.
OysBio Wallet is on the
[Chrome Web Store](https://chromewebstore.google.com/detail/oysbio-wallet/ehlhmoebnkcbjifpooeaalihnacjoodc).

</td>
<td width="50%" valign="top">

**Deploy a contract**

Builds for `paris`, `shanghai` and `cancun` deploy. Verify the source on the explorer's Verify page. Multicall3,
the CREATE2 deployer, CreateX, Permit2 and the ERC-4337 EntryPoints are at their usual addresses.

</td>
</tr>
</table>

**Use the [SDK](https://github.com/OYSBIOCHAIN/OYS-BIO-SDK)**

```js
import { oysbio, waitForSafe } from '@oysbio/sdk';
import { createPublicClient, http } from 'viem';

const client = createPublicClient({ chain: oysbio, transport: http() });
const receipt = await waitForSafe(client, { hash });   // resolves once the transaction is in a safe block
```

**Run a node**

Download the package of your network from the
[latest release](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases/latest), check it, then start it:

```bash
sha256sum -c oysbio-node-<version>-mainnet.SHA256SUMS
./oysbio-node.sh init     # data folder with the genesis block
./oysbio-node.sh start    # full node; Ctrl+C stops it cleanly
./oysbio-node.sh info     # block, safe block and peers
```

The package README covers RPC nodes, Windows, systemd and snapshots. Validators are approved partners voted in by
the existing validators: see [release/README.md](release/README.md).

## Official contracts on the Mainnet

| Contract | Address |
| :-- | :-- |
| Fee vault | [`0x842f1B0B10b44E374d8A80dd9faC17542908794C`](https://explorer.oys.bio/address/0x842f1B0B10b44E374d8A80dd9faC17542908794C) |
| WOYS (wrapped OYS) | [`0x1D67eE9FAbD68cC2a9968073f8c2544cDe8A3643`](https://explorer.oys.bio/address/0x1D67eE9FAbD68cC2a9968073f8c2544cDe8A3643) |
| OysBio DeFi router | [`0xEe7d7d1f9e854e1ac15B91ace9D2813668F58a97`](https://explorer.oys.bio/address/0xEe7d7d1f9e854e1ac15B91ace9D2813668F58a97) |
| OysBio DeFi factory | [`0x3ED545A930D65BA843368Bbf74C6e39Ab4BCdF6D`](https://explorer.oys.bio/address/0x3ED545A930D65BA843368Bbf74C6e39Ab4BCdF6D) |
| NFT market (version 2) | [`0xb4d4b09F4D6A5c9b02649605d50766eC9d4eB8cc`](https://explorer.oys.bio/address/0xb4d4b09F4D6A5c9b02649605d50766eC9d4eB8cc) |
| Multi-Send V2 | [`0x7A0df6218244f87cB6aBF2ad30a1d061e9AFb0C0`](https://explorer.oys.bio/address/0x7A0df6218244f87cB6aBF2ad30a1d061e9AFb0C0) |
| Safe proxy factory (Safe 1.4.1) | [`0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`](https://explorer.oys.bio/address/0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67) |
| Private transfers: vault of the optional trial | [`0x1a0F22d8BF6542006d4011925B016489992d2817`](https://explorer.oys.bio/address/0x1a0F22d8BF6542006d4011925B016489992d2817) |

Every contract is verified on the explorer. The full list, with the vesting contracts, Safes and timelocks of each
allocation, is in [`chain/mainnet/contracts.json`](chain/mainnet/contracts.json) and on
[oys.bio/contracts](https://oys.bio/contracts).

## What is in this repository

| Folder | Content |
| :-- | :-- |
| [`chain/`](chain) | Genesis, network settings, validator registry and contract registry of both networks |
| [`contracts/src/`](contracts/src) | Source of the OysBio contracts: vesting, Multi-Send, timelock, mining, staking, claim, fee vault, the NFT market, OysBio Studio and the vault of the private transfers trial |
| [`contracts/vendor/`](contracts/vendor) | The Safe 1.4.1 build and the Uniswap V2 build of OysBio DeFi (three recorded edits), with their compiler inputs and provenance |
| [`patches/`](patches) | The OysBio changes to go-ethereum v1.13.15: branding, Clique fallback signing, security fixes, reorg guard, BFT safe quorum, and in `evm-ext/` the EVM extension with its activation schedules |
| [`release/`](release) | The node package for operators, how it is built, and the notes of each release |
| [`docs/`](docs) | Whitepaper, tokenomics and technical documentation (PDF) |

## Releases and reproducible builds

Both networks run node release **1.6.3** (fixes in the transaction pool, the sync and the RPC interface; hybrid
accounts from Mainnet block 840,000 and Testnet block 920,000, and the hybrid seal key of a new Mainnet validator).
Every node needs 1.6.2 or later on the Mainnet and 1.6.1 or later on the Testnet; 1.6.3 is recommended on both. Each [release](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases)
carries the binaries for Linux, macOS and Windows, the operator packages of both networks, `SHA256SUMS` and the full
source (`oysbio-source-<version>.tar.gz`), which rebuilds the binaries byte for byte with the command in the
package's `source/BUILD.md`. The [Release workflow](.github/workflows/release.yml) attaches only files that match
their checksums and the sha256 written in [`release/notes/`](release/notes).

On every push the [CI](.github/workflows/ci.yml) rebuilds the node from go-ethereum and the patches in `patches/`,
fails if the binary differs from release 1.0.3 with the EVM extension, and runs the node tests.

<details>
<summary><b>Rebuild it yourself</b></summary>

<br>

With Go 1.27.4, in a checkout of this repository:

```bash
git -c core.autocrlf=false clone --depth 1 --branch v1.13.15 https://github.com/ethereum/go-ethereum.git geth
cd geth    # commit c5ba367eb6232e3eddd7d6226bfd374449c63164
git apply ../patches/oysbio-branding.patch ../patches/oysbio-clique-fallback.patch ../patches/oysbio-security.patch \
          ../patches/oysbio-reorg-guard.patch ../patches/oysbio-2026-11-bft-safe.patch
git apply ../patches/evm-ext/oysbio-evm-ext-1945ef0.patch ../patches/evm-ext/schedule-testnet-65a158a.patch \
          ../patches/evm-ext/schedule-mainnet-ca0fdeb.patch
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags '-s -w' -o oysbio-linux-amd64 ./cmd/geth
sha256sum oysbio-linux-amd64
# f99e9ac8f3bf8408c27d59d3e70bf5cff06b62dd1015c3ebfe0f022980f17eaa  (release 1.0.3 with the EVM extension)
```

Release 1.0.4 adds the fee vault on top, release 1.0.5 a crash fix in Clique header verification, release 1.1.0
the hybrid validator seal on the Testnet, release 1.2.0 the same seal on the Mainnet, release 1.2.1 faster block
propagation, release 1.3.0 the one-time allocation change, release 1.3.1 a `safe` tag that never goes back and one
sealed block per parent, release 1.4.0 the private vault of the Testnet, release 1.5.0 hybrid finality, release 1.5.1 repairs to the validator
lock, release 1.5.2 the minimum priority fee of 1 gwei, release 1.6.1 hybrid accounts, release 1.6.2 the hybrid
seal key of a new Mainnet validator, and release 1.6.3 fixes in the pool, the sync and the RPC interface; rebuild each from
`oysbio-source-<version>.tar.gz` on its release page.

</details>

## Security

Every change goes through an internal security review (revision 12.27 of 25 December 2026; a summary is on
[oys.bio/security](https://oys.bio/security)). It is not an external audit. An external review of the
consensus patches, the EVM extension, the vesting contract, and the release contract with its price reserve is
required before Network Launch. OysBio DeFi (the
token exchange and the NFT market) runs on the Mainnet since 29 November 2026 on that internal review; its
external audit is still to come. Private transfers are an optional trial on the Mainnet since 17 December 2026, also on
that internal review only: at most 100,000 OYS, without a fixed end. The bridge to Sepolia runs on the Testnet only, with test funds.

> [!IMPORTANT]
> Found a vulnerability? Report it privately: Security tab, "Report a vulnerability" (see [SECURITY.md](SECURITY.md)).
> Please do not open a public issue for it.

## Changes and license

Changes per release are in [CHANGELOG.md](CHANGELOG.md); questions and bug reports go to
[Issues](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/issues).

The OysBio code in this repository is under the [MIT licence](LICENSE). The patches in `patches/` are changes to
go-ethereum and keep its licences (LGPL-3.0 for the library, GPL-3.0 for the command-line programs); the Safe 1.4.1
contracts in `contracts/vendor/safe-1.4.1/` keep the LGPL-3.0, and the Uniswap V2 build in
`contracts/vendor/uniswap-v2/` keeps the GPL-3.0-or-later. The OYS BIO CHAIN name and logo are trademarks and are
not covered by the MIT licence.

<br>

<p align="center">
  <a href="https://oys.bio">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/oys-bio-chain-symbol-on-dark-256.png">
      <img src=".github/assets/oys-bio-chain-symbol-on-light-256.png" alt="OYS BIO CHAIN" width="64">
    </picture>
  </a>
  <br>
  <sub><a href="https://oys.bio">oys.bio</a> · <a href="https://explorer.oys.bio">explorer.oys.bio</a> · <a href="https://docs.oys.bio">docs.oys.bio</a></sub>
</p>
