# Contributing

Thank you for helping OysBio Chain. Issues and pull requests are welcome.

## Before you start

- **Security issues** go through private vulnerability reporting, never a public issue: see [SECURITY.md](SECURITY.md).
- For a change larger than a small fix, open an issue first so the approach can be agreed before you write code.
- Changes to the consensus rules (`patches/`) need a scheduled node release that every validator installs. They are
  reviewed with particular care and may take longer.

## Repository layout

See the table in [README.md](README.md). Each folder has its own README.

## Running the checks locally

The same checks run in CI (`.github/workflows/ci.yml`) on every push and pull request.

```bash
# Node: rebuild from upstream go-ethereum v1.13.15 with the patches (see README), then
go test ./params/ ./core/vm/... ./core/forkid/ ./consensus/clique/ ./crypto/ecies/ ./eth/protocols/eth/

# Contracts: Foundry suite
cd contracts && npm ci
cd foundry && forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git && forge test

# Shared libraries (explorer/web/src/lib) used by the contract tests and the SDK: installs viem in the root
npm ci

# Contracts: integration tests on a real local node (needs bin/oysbio-linux-amd64 built from the patches)
cd contracts && npm test

# SDK: copies of the shared libraries up to date, then the offline tests (the others need a local node and explorer)
cd sdk && npm ci && node scripts/sync-core.mjs --check
node --test --test-name-pattern="chain definitions|wallet parameters" test/sdk.test.mjs

# Wallet
cd wallet && npm ci && npm test && npm run build

# Foundry template
cd templates/foundry && forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git --shallow && forge test
```

Requirements: Node.js 22.13 or newer, Foundry, Go 1.27.4 (with Go 1.21 or newer installed, `GOTOOLCHAIN=go1.27.4`
downloads it), git.

## Pull requests

- One topic per pull request, with a description of what changes and why.
- Add or update tests for the behaviour you change; all checks must pass.
- Contracts are compiled with solc 0.8.38 and EVM version `paris`. Do not change the source of a deployed contract:
  its verified source on the explorer must keep matching the deployed code.
- Keep secrets out of the repository: no private keys, mnemonics, passwords or `.env` files.
- Write documentation and commit messages in English.

By contributing you agree that your contribution is licensed under the licence of the part you change (see
[LICENSE](LICENSE)).

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
