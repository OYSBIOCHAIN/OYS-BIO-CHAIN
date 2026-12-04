# @oysbio/sdk

JavaScript SDK for [OysBio Chain](https://oys.bio) on top of [viem](https://viem.sh): chain definitions,
a client for the OysBio Explorer API, Safe finality (`waitForSafe`), wallet helpers, the testnet faucet,
contract verification, and the Multi-Send, multisig and governance logic of OysBio Explorer.
Browsers and Node 20+.

| Network | Chain ID | Coin | RPC | Explorer |
|---|---|---|---|---|
| OysBio Chain | 69797 | OYS | `https://rpc.oys.bio` (`wss://rpc.oys.bio/ws`) | https://explorer.oys.bio |
| OysBio Chain Testnet | 69798 | tOYS | `https://testnet-rpc.oys.bio` (`wss://testnet-rpc.oys.bio/ws`) | https://explorer-testnet.oys.bio |

## Install

```bash
npm install @oysbio/sdk viem
```

Current viem releases pin `ws` 8.21.0, which has a published advisory. Until viem moves on, add
`"overrides": { "ws": "8.23.1" }` to your own `package.json` and install again; an override inside the SDK does not
reach your project.

## Chains

```js
import { oysbio, oysbioTestnet, oysbioChain } from '@oysbio/sdk';
import { createPublicClient, http } from 'viem';

const client = createPublicClient({ chain: oysbio, transport: http() });          // public endpoints
const mine = oysbioChain('testnet', { rpcUrl: 'http://127.0.0.1:9545' });         // your own node
```

`EVM_VERSION` is `"paris"`, the default compile target. Since the A3 upgrade the chain also runs PUSH0, MCOPY
and transient storage, so `shanghai` and `cancun` builds deploy too (`EVM_VERSIONS`); blobs are not supported.
`BLOCK_TIME_SECONDS` is 3.

Both chains carry Multicall3 at `0xcA11bde05977b3631167028862bE2a173976CA11` (`chain.contracts.multicall3`), so
`client.multicall()` and batched reads work as on Ethereum. The other standard contracts are at their usual addresses
too: the CREATE2 deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C`, CreateX, Permit2 and the ERC-4337
EntryPoints v0.6, v0.7 and v0.8.

## Finality

```js
import { waitForSafe, getSafeBlock, isSafe } from '@oysbio/sdk';

const hash = await wallet.sendTransaction({ to, value });
const receipt = await waitForSafe(client, { hash, onStatus: (s) => console.log(s) });  // 'included', then 'safe'
const safe = await getSafeBlock(client);                                               // { number, hash, timestamp }
```

`waitForSafe` throws if the transaction reverted, left the canonical chain, or was not Safe in time (default
180 s). A block is usually Safe a few seconds after it is sealed. Credit a deposit only once it is Safe.

## Explorer API

```js
import { createExplorerClient, oysbio } from '@oysbio/sdk';

const explorer = createExplorerClient({ chain: oysbio });          // or { apiUrl }, { apiKey }
const tx = await explorer.tx(hash);                                 // tx.finality.safe
const page = await explorer.address('0x…', { tab: 'transfers' });
const holders = await explorer.token(tokenAddress, { tab: 'holders' });
const pools = await explorer.swap();                                // OysBio DeFi pools and tokens
const es = new EventSource(explorer.liveUrl);                       // new blocks, as Server-Sent Events
```

Every endpoint of the [explorer API](https://explorer.oys.bio/developers/api) has a method (network, blocks,
transactions, addresses, tokens, NFTs, contracts, Multi-Send, multisig, faucet, OysBio DeFi, and the testnet
bridge, intents, mining, staking and private transactions); `explorer.request(path, { query })` reaches any other.
Errors throw `ExplorerError` with `status` and the server's message.

Without a key, programs may make 2 requests per second per IP; with an API key (`apiKey`, or the
`OYSBIO_API_KEY` environment variable) 10. `POST` requests are accepted from servers and from the explorer
itself, not from browsers on other sites.

## Wallets

```js
import { addOrSwitchChain, watchToken, oysbio } from '@oysbio/sdk';

await addOrSwitchChain(window.ethereum, oysbio);   // 'switched' or 'added'
await watchToken(window.ethereum, { address, symbol: 'USDC', decimals: 6 });
```

`addOrSwitchChain` adds the network when the wallet does not know it, and connects first when the wallet lets
only connected sites change the network (code 4100, as OysBio Wallet does).

## Contract verification (Node)

```js
import { createExplorerClient, verifyContract, oysbioTestnet } from '@oysbio/sdk/node';
import { privateKeyToAccount } from 'viem/accounts';

await verifyContract({
  explorer: createExplorerClient({ chain: oysbioTestnet }),
  account: privateKeyToAccount(process.env.PRIVATE_KEY),   // only signs in (EIP-4361); sends nothing
  address: '0x…', contract: 'src/MyToken.sol:MyToken', buildInfoDir: 'out/build-info',
});
```

Reads Foundry (`build_info = true` in `foundry.toml`) and Hardhat build info. A contract that is already
verified with an exact match counts as done.

## Command line

```bash
npx oysbio chain      --network mainnet                    # chain ID, endpoints, wallet_addEthereumChain parameters
npx oysbio faucet     0xYourAddress                        # testnet coins
npx oysbio safe-block --network mainnet                    # newest final block
npx oysbio wait-safe  0xTxHash                             # waits until the transaction is final
npx oysbio verify     0xContract src/MyToken.sol:MyToken --build-info out/build-info
npx oysbio version
```

Options: `--network mainnet|testnet` (default testnet), `--rpc <url>`, `--explorer <explorer root>`; or
`OYSBIO_NETWORK`, `OYSBIO_RPC_URL`, `OYSBIO_EXPLORER_URL`. `verify` reads the key from `OYSBIO_PRIVATE_KEY` or
`PRIVATE_KEY`.

## Multi-Send, multisig and governance

```js
import { planBatches, callFor, checkReceipt } from '@oysbio/sdk/multisend';
import { createSafeCall, safeTxTypedData, packSignatures, execCall, templates } from '@oysbio/sdk/multisig';
import { scheduleTx, executeTx, operationId, actions } from '@oysbio/sdk/governance';
```

The same code the explorer's Multi-Send, Multisig and Governance pages use: batching transfers by real gas,
creating Safes (1.4.1) at a predictable address, building the EIP-712 `SafeTx` for owners to sign and the
`execTransaction` call, and timelock operations.

## Links

- Developer documentation: https://explorer.oys.bio/developers
- OysBio: https://oys.bio

## Development

In the OysBio repository (`sdk/`):

| Command | |
|---|---|
| `npm test` | Shared code up to date, then the offline tests (no network) |
| `npm run test:live` | Read-only tests against the public mainnet and testnet endpoints (no transaction) |
| `npm run test:local` | Integration tests against a local testnet node and explorer (`OYSBIO_RPC_URL`, `OYSBIO_EXPLORER_URL`) |
| `npm run sync` | Copy the shared Multi-Send, multisig and governance code from `explorer/web/src/lib` into `src/core` |

## License

MIT
