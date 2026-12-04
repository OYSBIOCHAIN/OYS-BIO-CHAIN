# OysBio Chain: Foundry template

ERC-20 token (burnable, EIP-2612 permit, owner can mint) with tests and a deployment script, set up
for OysBio Chain. Full guide: [Deploy contracts](https://docs.oys.bio/deploy).

```bash
unzip oysbio-foundry-template.zip -d my-token && cd my-token   # https://docs.oys.bio/downloads
forge install foundry-rs/forge-std@v1.17.0 OpenZeppelin/openzeppelin-contracts@v5.4.0 --no-git --shallow
forge build && forge test
cp .env.example .env              # PRIVATE_KEY, OYSBIO_TESTNET_RPC
source .env                       # PowerShell: set the variables with $env:NAME="value"
forge script script/Deploy.s.sol --rpc-url oysbio_testnet --broadcast
npx -p @oysbio/sdk oysbio verify <address> src/MyToken.sol:MyToken --network testnet   # https://docs.oys.bio/sdk
```

Testnet coins: [faucet.oys.bio](https://faucet.oys.bio) or `npx -p @oysbio/sdk oysbio faucet <address>`.

## Why these settings

| Setting | Reason |
|---|---|
| `evm_version = "paris"` | Runs on every OysBio node and with every tool. OysBio has `PUSH0`, `MCOPY`, `TLOAD` and `TSTORE` (mainnet from block 57,000, testnet from block 147,100) but no blob opcodes; see https://docs.oys.bio/networks |
| OpenZeppelin **v5.4.0** | From 5.5, `Strings` (used by ERC-721, EIP-712, `ERC20Permit`) pulls in the Cancun `mcopy` opcode and does not compile for `paris` |
| `build_info = true` | `oysbio verify` sends the exact compiler input to OysBio Explorer |
| `solc_version = "0.8.28"` | Any 0.8.x works with `paris`; pin one so builds are reproducible |

Tested end to end on the OysBio testnet: install, build, test, faucet, deploy, Safe finality and exact verification.
