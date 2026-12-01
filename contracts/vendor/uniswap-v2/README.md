# Uniswap V2 for OysBio DeFi

The token exchange of OysBio DeFi ([app.oys.bio](https://app.oys.bio)) is Uniswap V2 with three edits. This folder holds
the compiled contracts, the exact compiler inputs (with the full Solidity sources) and the record of where they come
from.

| File | Content |
| --- | --- |
| `PROVENANCE.json` | The npm packages and their integrity hashes, the compilers, the comparison with the bytecode Uniswap published, every edit, the init code hash and the SHA-256 of the files here |
| `standard-input-core.json`, `standard-input-periphery.json` | Solidity standard JSON inputs with all sources: what the explorer verified, and what rebuilds the files below |
| `UniswapV2Factory.json`, `UniswapV2Pair.json`, `UniswapV2Router02.json`, `WOYS.json` | ABI and bytecode |

## Where it comes from

- `@uniswap/v2-core@1.0.1` (solc 0.5.16), `@uniswap/v2-periphery@1.1.0-beta.0` and `@uniswap/lib@1.1.1` (solc 0.6.6),
  optimizer 999,999 runs, EVM version `istanbul`.
- `contracts/scripts/vendor-swap.mjs` takes the packages from npm, checks their integrity, and first compiles the
  unchanged sources: the factory and the pair come out identical to the bytecode Uniswap published, metadata included;
  the router and WETH9 come out identical apart from the trailing metadata hash, which the published build does not
  carry. Only then does it apply the edits and compile again.

## The three edits

1. The pool token is named "OysBio DeFi LP" with the symbol OYS-LP (it was "Uniswap V2", UNI-V2).
2. WETH9 is deployed as WOYS, "Wrapped OYS" (file and contract renamed, name and symbol changed).
3. The router library carries the init code hash of the edited pair,
   `0xf892ce409450d289d9c10b45a438dbddc03da33da8bd86b60e44b71ae98f18eb`, so that it finds the pools this factory creates.

Nothing else is changed. The deployed addresses are in `chain/<network>/contracts.json` under `swap`.
`node contracts/scripts/check-defi.mjs --network mainnet --rpc <url>` compares the code on chain with these files.

## Licence

Uniswap V2 is free software under the GNU General Public License, version 3 or (at your option) any later version.
The files in this folder, including the three edits, are distributed under the same licence; its text is in
[COPYING](COPYING). The rest of this repository is under the MIT licence unless a folder says otherwise. "Uniswap" is
a trademark of its owner; OysBio DeFi is not affiliated with or endorsed by Uniswap Labs.
