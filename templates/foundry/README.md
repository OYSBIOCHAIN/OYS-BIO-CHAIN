# OysBio Chain: Foundry template

ERC-20 token (burnable, EIP-2612 permit, owner can mint) with tests and a deployment script, set up
for OysBio Chain. Full guide: [Deploying contracts](../../developers/deploy.md).

```bash
cp -r templates/foundry my-token && cd my-token
forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git --shallow
forge build && forge test
cp .env.example .env              # PRIVATE_KEY, OYSBIO_TESTNET_RPC
source .env                       # PowerShell: set the variables with $env:NAME="value"
forge script script/Deploy.s.sol --rpc-url oysbio_testnet --broadcast
oysbio verify <address> src/MyToken.sol:MyToken --network testnet   # SDK command, see developers/sdk.md
```

Testnet coins: the faucet on the testnet explorer (`/testnet/faucet`) or `oysbio faucet <address>`.

## Why these settings

| Setting | Reason |
|---|---|
| `evm_version = "paris"` | OysBio runs London rules without Shanghai: no `PUSH0`. Newer defaults fail to deploy |
| OpenZeppelin **v5.4.0** | From 5.5, `Strings` (used by ERC-721, EIP-712, `ERC20Permit`) pulls in the Cancun `mcopy` opcode and does not compile for `paris` |
| `build_info = true` | `oysbio verify` sends the exact compiler input to OysBio Explorer |
| `solc_version = "0.8.28"` | Any 0.8.x works with `paris`; pin one so builds are reproducible |

Tested end to end on the OysBio testnet (install, build, test, faucet, deploy, Safe finality, exact
verification): `sdk/test/template.e2e.mjs`.
