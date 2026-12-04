# Shared libraries

These files are the logic shared by the OysBio explorer and apps ([explorer.oys.bio](https://explorer.oys.bio),
[app.oys.bio](https://app.oys.bio)), the contract tests, the miner and the SDK. Only these files of the explorer are in this
repository; the explorer is in [OYSBIOCHAIN/OYS-BIO-Explorer](https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer) and OysBio Wallet
in [OYSBIOCHAIN/OYS-BIO-EXTENSIONS](https://github.com/OYSBIOCHAIN/OYS-BIO-EXTENSIONS).

| File | Used for |
| --- | --- |
| `multisig-core.js` | Safe 1.4.1: creating a Safe, the EIP-712 transaction hash, collecting and packing signatures |
| `governance-core.js` | The 48-hour timelock: scheduling, executing and cancelling operations, operation ids |
| `multisend-core.js`, `multisend-abi.js` | Multi-Send: checking a payment list, planning batches, reading receipts and revert reasons |
| `mining-core.js`, `keccak-f.js` | Mining: the solution search and the digest the mining contract checks |

- `contracts/test/` and `miner/` import them directly.
- `sdk/src/core/` holds copies of the multisig, governance and Multi-Send files. After a change here, run
  `npm run sync` in `sdk/`; `npm test` there fails while a copy is out of date.
- They import `viem`, which `npm ci` in the repository root installs.
