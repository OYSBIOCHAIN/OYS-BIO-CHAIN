# OysBio Chain node __VERSION__: __NAME__

This package runs a node of __NAME__ (chain ID __CHAIN_ID__) on Linux, macOS or Windows: a full node, a public RPC node or a validator. The complete guides are on **https://docs.oys.bio**: Run a node, Run a validator, Sentry architecture, Seed nodes and snapshots.

__NETWORK_NOTE_EN__

| Network | |
| --- | --- |
| Name | __NAME__ |
| Chain ID | __CHAIN_ID__ |
| Coin | __SYMBOL__, 18 decimals |
| Block time | __PERIOD__ seconds |
| Public RPC | __RPC_URL__ |
| Explorer | __EXPLORER_URL__ |
| P2P port | __P2P_PORT__, TCP and UDP |
| RPC ports (`rpc` role) | __HTTP_PORT__ HTTP, __WS_PORT__ WebSocket, on 127.0.0.1 |

## Contents

| Path | Content |
| --- | --- |
| `bin/` | The `oysbio` program for linux-amd64, linux-arm64, darwin-amd64, darwin-arm64 and windows-amd64 |
| `oysbio-node.sh`, `oysbio-node.ps1` | The node script for Linux and macOS, and for Windows |
| `node.env.example` | Settings; copy it to `node.env` |
| `network/genesis.json` | The genesis block of __NAME__. Do not edit it |
| `network/peers.txt` | Public seed nodes the node connects to first |
| `linux/oysbio-node-__NETWORK__.service` | systemd unit |
| `source/` | How to rebuild the binaries byte for byte (`BUILD.md`) and `build-info.json` (source commit, toolchain, checksums) |
| `SHA256SUMS` | Checksum of every file in this package |
| `COPYING`, `COPYING.LESSER` | GPL v3 and LGPL v3 licence texts |

## 1. Check the download

Compare the archive with the checksum on https://docs.oys.bio/downloads (served over HTTPS by OysBio), then check every file after unpacking:

```bash
sha256sum -c oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS --ignore-missing
tar -xzf oysbio-node-__VERSION__-__NETWORK__.tar.gz && cd oysbio-node-__VERSION__-__NETWORK__
sha256sum -c SHA256SUMS            # macOS: shasum -a 256 -c SHA256SUMS
```

On Windows: `Get-FileHash bin\oysbio-windows-amd64.exe`, and compare with the line in `SHA256SUMS`.

## 2. Run a node

```bash
cp node.env.example node.env       # ROLE, NAT and peers; see the comments in the file
./oysbio-node.sh init              # data folder with the genesis block
./oysbio-node.sh start             # foreground; Ctrl+C stops it cleanly
./oysbio-node.sh info              # in a second terminal: block, safe block, peers
```

Windows: `Copy-Item node.env.example node.env`, then `.\oysbio-node.ps1 init`, `.\oysbio-node.ps1 start`, `.\oysbio-node.ps1 info`.

The node connects to the seed nodes in `network/peers.txt` and to `EXTRA_PEERS`. While no public seed node is listed there, it shows `peers: 0`: it holds the chain up to the snapshot you import and gets new blocks once it has a peer. To start from a recent block instead of genesis, import a chain snapshot first: `./oysbio-node.sh import <file>` (see Seed nodes and snapshots on docs.oys.bio).

| Command | What it does |
| --- | --- |
| `init [--validator]` | Prepare the data folder (and a validator key with its seal key, `data/pqseal.key`) |
| `start` | Run the node |
| `import <file>` | With the node stopped: import a chain snapshot (`.rlp` or `.rlp.gz`); every block is executed and checked |
| `info` | Block, safe block, peers, validators online, enode |
| `console` | JavaScript console on the running node |
| `version` | Program version |
| `vote add\|remove\|discard 0x…`, `votes` | Validators: vote a validator in or out, see votes in progress |
| `halt "reason"`, `rollback <block>`, `resume` | Validators, emergency only, when the OysBio team asks |

**As a service on Linux:**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin oysbio   # once per machine
sudo cp -r . /opt/oysbio-node-__NETWORK__ && sudo chown -R oysbio:oysbio /opt/oysbio-node-__NETWORK__
sudo cp /opt/oysbio-node-__NETWORK__/linux/oysbio-node-__NETWORK__.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now oysbio-node-__NETWORK__
journalctl -u oysbio-node-__NETWORK__ -f
```

For an RPC node set `ROLE=rpc`, keep `HTTP_ADDR=127.0.0.1` and put nginx or Caddy with HTTPS and a rate limit in front.

## 3. Validators

Validators are authorized partners; the current validators vote a new one in. The rules and the application are on https://github.com/OYSBIOCHAIN/OYS-BIO-VALIDATORS. Read **Run a validator** and **Sentry architecture** on docs.oys.bio before you start: the validator machine never opens HTTP RPC, accepts peers only from its sentries and the other validators, and runs one key on one server only. `init --validator` also makes the seal key of the hybrid validator seal (`data/pqseal.key`, never shared) and its public key `data/pqseal.pub.json`, which you send to OysBio with the address and the enode; `start` loads the seal key by itself.

## 4. Upgrades

Every node must run a release that knows each network upgrade before its block. This release carries the full schedule of both networks:

| Upgrade | Mainnet | Testnet |
| --- | --- | --- |
| OysBio EVM extension (`PUSH0`, `MCOPY`, `TLOAD`, `TSTORE`) | block 57,000 | block 147,100 |
| Fee vault (every gas fee to the fee vault contract, nothing burned) | block __FEEVAULT_MAINNET__ | block __FEEVAULT_TESTNET__ |
| Hybrid validator seal (ML-DSA-44 next to secp256k1) | block 457,750 | block 555,000 |
| Allocation change (one block, the total supply stays the same) | block 520,000 | block 612,800 |
| Private vault of the Testnet | none | block 642,000 |
| Hybrid finality (blocks go on becoming safe while a validator is away) | block 730,000 | block 810,000 |
| Hybrid accounts, optional (transaction type `0x50`) | block 840,000 | block 920,000 |
| Second allocation change (one block, the total supply stays the same) | block 957,300 | block 1,056,000 |

To upgrade, stop the node, replace `bin/`, `oysbio-node.*` and `network/` with the new package, and start again. The data folder stays.

## Licence and source

`oysbio` is go-ethereum v1.13.15 with the OysBio changes: the Clique fallback rule, the BFT safe block with validator locks, security backports, the EVM extension, the fee vault, the hybrid validator seal, hybrid finality and hybrid accounts. It is free software under the **GNU GPL v3** (the program) and the **GNU LGPL v3** (the libraries); see `COPYING` and `COPYING.LESSER`. The complete source of this release is `oysbio-source-__VERSION__.tar.gz` on https://docs.oys.bio/downloads (commit `__COMMIT__`), and `source/BUILD.md` rebuilds these binaries byte for byte. This software comes with **no warranty**.
