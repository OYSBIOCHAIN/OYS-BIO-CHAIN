# OYS BIO CHAIN

[![CI](https://github.com/OYSBIOCHAIN/OYS-BIO-Chain/actions/workflows/ci.yml/badge.svg)](https://github.com/OYSBIOCHAIN/OYS-BIO-Chain/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Official source code of OYS BIO CHAIN (OysBio Chain), an EVM-compatible blockchain with Proof of Authority consensus,
an extended EVM opcode set and the native OYS ecosystem infrastructure. It is the network of OysBio, a personal health
intelligence platform. Its native coin is **OYS**. Website: [oys.bio](https://oys.bio) · Explorer: [explorer.oys.bio](https://explorer.oys.bio) ·
Apps: [app.oys.bio](https://app.oys.bio)

| | Mainnet | Testnet |
| --- | --- | --- |
| Chain ID | 69797 (`0x110a5`) | 69798 (`0x110a6`) |
| Coin | OYS, 18 decimals | tOYS, 18 decimals, no value |
| RPC | `https://rpc.oys.bio` | `https://testnet-rpc.oys.bio` |
| Explorer | `https://explorer.oys.bio` | `https://explorer-testnet.oys.bio` |
| Block time | 3 s (about 9 s in fallback mode) | 3 s |
| EVM | London plus PUSH0, MCOPY, TLOAD and TSTORE from block 57,000 | the same from block 147,100 |

A block is final when it is **safe**: ask any node with `eth_getBlockByNumber("safe", false)`.

## Install

| What | Where |
| --- | --- |
| **Run a node** (full node, RPC node, validator) | [OYSBIOCHAIN/oys-bio](https://github.com/OYSBIOCHAIN/oys-bio): installation guide and source |
| **Run your own explorer** | [OYSBIOCHAIN/OYS-BIO-Explorer](https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer) |
| **JavaScript / TypeScript SDK** | [`@oysbio/sdk` on npm](https://www.npmjs.com/package/@oysbio/sdk): `npm install @oysbio/sdk viem` ([guide](sdk/README.md)) |
| **Browser wallet** | [wallet.oys.bio](https://wallet.oys.bio) (download and install steps), source in [OYSBIOCHAIN/OYS-BIO-EXTENSIONS](https://github.com/OYSBIOCHAIN/OYS-BIO-EXTENSIONS) |
| **Add the network to a wallet** | RPC and chain ID in the table above, or "Add to wallet" on the [explorer](https://explorer.oys.bio) |
| **Deploy a contract** | [developers/deploy.md](developers/deploy.md), or start from the Foundry template in [`templates/foundry/`](templates/foundry) |

## What is in this repository

| Folder | Content |
| --- | --- |
| `contracts/` | System contracts (vesting, Multi-Send, timelock governance, mining, staking, claim) and OysBio DeFi (the NFT market, and in `contracts/vendor/uniswap-v2/` a Uniswap V2 build with three recorded edits), with tests and deploy scripts. The deployed addresses are in `chain/<network>/contracts.json` and verified on the explorer |
| `sdk/` | `@oysbio/sdk` on viem: chain definitions, explorer API client, Safe finality, contract verification |
| `templates/foundry/` | Foundry project to start from: an ERC-20 with permit on OpenZeppelin 5.4 |
| `developers/` | Developer documentation (JSON-RPC, deploying contracts, explorer API, SDK, wallets); the explorers serve it at `/developers` |
| `examples/` | A Node.js example and a wallet dApp example |
| `wallet/` | Source of OysBio Wallet, a Manifest V3 browser extension |
| `patches/` | The OysBio changes to go-ethereum v1.13.15 (commit `c5ba367e`): branding, Clique fallback signing, security fixes, reorg guard, BFT safe quorum with validator locks, and in `patches/evm-ext/` the OysBio EVM extension (A3) with its activation schedules. The same changes as git commits: [OYSBIOCHAIN/oys-bio](https://github.com/OYSBIOCHAIN/oys-bio) |
| `release/` | The node package for validator and RPC operators, and how it is built and signed |
| `chain/` | Genesis, network settings, validator registry and contract registry of both networks |
| `explorer/web/src/lib/` | Multisig, governance, Multi-Send, mining and swap logic shared by the explorer, the contract tests, the SDK and the wallet |
| `miner/` | The command-line OYS miner |
| `listing/` | Chain registry entries |
| `brand/` | The OYS BIO CHAIN logo package |
| `docs/` | Whitepaper, tokenomics and technical documentation (PDF) |

## Build the node from source

The node is go-ethereum v1.13.15 (`c5ba367eb6232e3eddd7d6226bfd374449c63164`) with the five patches in `patches/`,
applied in the order given in `release/template/source/BUILD.md` (release 1.0.3). The release now running on both
networks adds the OysBio EVM extension on top of that tree, in this order:
`patches/evm-ext/oysbio-evm-ext-1945ef0.patch`, `patches/evm-ext/schedule-testnet-65a158a.patch`,
`patches/evm-ext/schedule-mainnet-ca0fdeb.patch`. It is built with Go 1.27.4:
`CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags '-s -w' ./cmd/geth`; the Linux amd64 binary of that
release has sha256 `f99e9ac8f3bf8408c27d59d3e70bf5cff06b62dd1015c3ebfe0f022980f17eaa`.

The same source is also published as a git history on top of go-ethereum's own history:
[OYSBIOCHAIN/oys-bio](https://github.com/OYSBIOCHAIN/oys-bio), tag `oysbio-v1.0.3-evmext`, one commit per change.

The build is reproducible: the `node` job in [CI](.github/workflows/ci.yml) rebuilds the binary from upstream and the
patches on every push and fails if its sha256 differs from the release. Check out go-ethereum with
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
| Wallet | `npm ci`, `npm test` and `npm run build` in `wallet/` |
| Foundry template | `forge install` and `forge test` in `templates/foundry/` |

## Security status

Every change goes through an internal security review (revision 9.7 of 4 December 2026; a summary is on
[oys.bio/security](https://oys.bio/security)). It is not an independent audit. An independent review of the
consensus patches, the EVM extension and the vesting contract is required before Network Launch. OysBio DeFi (the
token exchange and the NFT market) runs on the Mainnet since 29 November 2026 on that internal review; its
independent audit is still to come. The bridge to Sepolia, with its smart routing contract, runs on the Testnet only
and carries test funds; the Mainnet bridge stays closed until its own audit and review.

To report a vulnerability, follow [SECURITY.md](SECURITY.md): use GitHub's private vulnerability reporting on this
repository (Security tab, "Report a vulnerability"). Please do not open a public issue for it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Changes per release are in
[CHANGELOG.md](CHANGELOG.md).

## License

The OysBio code in this repository is under the [MIT licence](LICENSE). The patches in `patches/` are changes to
go-ethereum and keep its licences (LGPL-3.0 for the library, GPL-3.0 for the command-line programs); the Safe 1.4.1
contracts in `contracts/vendor/safe-1.4.1/` keep the LGPL-3.0, and the Uniswap V2 build in
`contracts/vendor/uniswap-v2/` keeps the GPL-3.0-or-later. The OYS BIO CHAIN name and logo are trademarks and are not covered
by the MIT licence.
