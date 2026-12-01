# Chain registry entries

Files for listing OysBio Chain in the public chain registries, so that wallets and chainlist.org can add the network
in one click and show the OYS logo.

| Path | Content |
| --- | --- |
| `logo/oys-coin.svg`, `logo/oys-coin.png` | The OYS coin logo (256 x 256) |
| `ethereum-lists/_data/chains/eip155-69797.json` | Mainnet entry for the ethereum-lists/chains repository (the source of chainid.network and chainlist.org) |
| `ethereum-lists/_data/chains/eip155-69798.json` | Testnet entry (`slip44: 1` marks a testnet) |
| `ethereum-lists/_data/icons/oysbio.json` | Logo for both networks; its IPFS CID is filled in once the logo is pinned |

## Steps

1. The RPC and explorer URLs in the files must answer over HTTPS before a submission; registries reject URLs they
   cannot reach. The explorer follows EIP-3091 (`/tx/<hash>`, `/address/<address>`, `/block/<number>`,
   `/token/<address>`).
2. Pin the logo to IPFS and put its CID in `icons/oysbio.json` (`ipfs://<CID>`).
3. Open a pull request to github.com/ethereum-lists/chains with the three JSON files, after running that
   repository's checks. Once merged, the network appears on chainid.network and chainlist.org.
4. MetaMask shows a native-coin logo only for chain IDs it maps in its own code; a request to MetaMask can be made with
   the registry entry, the public RPC and explorer, and the website as evidence.
5. A price appears in wallets only after OYS trades and is listed by price data providers.

Wallets that read `iconUrls` from `wallet_addEthereumChain` already get the logo from the explorer's
"Add to wallet" button.
