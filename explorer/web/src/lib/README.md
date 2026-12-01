# Shared libraries

These files are the logic shared by the OysBio explorer and apps ([explorer.oys.bio](https://explorer.oys.bio),
[app.oys.bio](https://app.oys.bio)), the contract tests and the SDK. Only these files of the explorer are in this
repository; the explorer application itself is not.

| File | Used for |
| --- | --- |
| `multisig-core.js` | Safe 1.4.1: creating a Safe, the EIP-712 transaction hash, collecting and packing signatures |
| `governance-core.js` | The 48-hour timelock: scheduling, executing and cancelling operations, operation ids |
| `multisend-core.js`, `multisend-abi.js` | Multi-Send: checking a payment list, planning batches, reading receipts and revert reasons |
| `mining-core.js`, `keccak-f.js` | Mining: the solution search and the digest the mining contract checks |
| `swap-core.js` | OysBio DeFi: the router, factory, pair and WOYS ABIs and the exact integer maths of the router (quotes, routes, price impact, slippage) |
| `smart-bridge.js` | The bridge between other chains: quotes from Relay, Across and deBridge, and the checks of each answer before a wallet signs (contracts built in, asset, amount, value, addresses) |
| `xchain-client.js` | The private bridge through NEAR Intents: the quote checked against the signature of NEAR Intents |
| `pins.js` | The contract addresses, fee and assets built into the pages and the wallet; a page refuses an API that names others |
| `market-assets.json`, `portfolio-core.js` | Values in money: the coins and tokens priced on each chain, the currencies offered, and the maths of values and of the 24-hour and 7-day moves (the Portfolio page of the app and OysBio Wallet) |

- `contracts/test/` imports them directly.
- `sdk/src/core/` holds copies of the multisig, governance and Multi-Send files. After a change here, run
  `npm run sync` in `sdk/`; `npm test` there fails while a copy is out of date.
- `wallet/src/core/swap-core.js` is a copy of `swap-core.js`, and `wallet/src/core/smart-bridge.js`, `xchain-client.js`
  and `pins.js` are copies of the bridge files, and `market-assets.json` and `portfolio-core.js` of the money files;
  `npm test` in `wallet/` fails while one is out of date.
- They import `viem`, which `npm ci` in the repository root installs.
