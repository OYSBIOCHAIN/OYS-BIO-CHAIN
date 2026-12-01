# OysBio Chain examples

| Example | What it shows |
|---|---|
| `wallet-dapp/index.html` | Browser dApp with no library: add or switch the network (EIP-3085, error 4902), connect, send and wait until the transaction is final (Safe), `personal_sign`, `eth_signTypedData_v4`. Every wallet call is printed on the page |
| `node/send-and-wait.mjs` | Server side with viem and `@oysbio/sdk`: sign with a key, send, wait for Safe, check the explorer |

```bash
npx http-server examples/wallet-dapp     # then open http://localhost:8080/?network=testnet
cd examples/node && npm install && PRIVATE_KEY=0x... node send-and-wait.mjs 0xRecipient 0.01
```

Both are tested against the testnet by `sdk/test/examples.e2e.mjs`. Guide: `developers/wallets.md`.
