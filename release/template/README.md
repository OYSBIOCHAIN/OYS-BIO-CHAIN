# OysBio Chain node __VERSION__: __NAME__

OysBio Chain is an EVM-compatible Proof of Authority network. Its native coin is **$OYS**. This package runs a node on Linux, macOS or Windows. A node can be one of three kinds:

| Role | What it does | Who runs it |
| --- | --- | --- |
| `fullnode` | Keeps a full, verified copy of the chain | Anyone |
| `rpc` | Full node that also serves JSON-RPC to wallets and apps | Partners who need their own API |
| `validator` | Seals blocks once the existing validators have voted its address in | Authorized partners |

| Network | Value |
| --- | --- |
| Name | __NAME__ |
| Chain ID | __CHAIN_ID__ |
| Coin | __SYMBOL__, 18 decimals |
| Consensus | Clique Proof of Authority with OysBio fallback signing |
| Block time | __PERIOD__ s, about __FALLBACK_TOTAL__ s when fewer than half of the validators are online |
| Validators in genesis | __GENESIS_VALIDATORS__ |
| Public RPC | __RPC_URL__ |
| Explorer | __EXPLORER_URL__ |

__NETWORK_NOTE_EN__

## Package contents

| Path | Content |
| --- | --- |
| `bin/` | `oysbio` binaries for linux-amd64, linux-arm64, darwin-amd64, darwin-arm64 and windows-amd64 |
| `oysbio-node.sh`, `oysbio-node.ps1` | Node script for Linux/macOS and for Windows |
| `node.env.example` | Settings. Copy it to `node.env` |
| `network/genesis.json` | The network's genesis block. Do not edit it |
| `network/peers.txt` | Public nodes to connect to first |
| `linux/oysbio-node-__NETWORK__.service` | systemd unit |
| `source/` | The patches applied to go-ethereum v1.13.15, how to rebuild byte-for-byte (`BUILD.md`), and `build-info.json` (upstream commit, patch and binary SHA-256) |
| `sbom/` | Software Bill of Materials (CycloneDX) for each binary |
| `SHA256SUMS` | Checksums of every file in this package |
| `COPYING`, `COPYING.LESSER` | GPL-3.0 and LGPL-3.0 licence texts |

## 1. Check the download

Every release comes with `oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS` and its signature `.SHA256SUMS.sig`. Take the OysBio release key (`allowed_signers`) from the OysBio website, not from the download server, then check the signature and the archive before unpacking:

```bash
ssh-keygen -Y verify -f allowed_signers -I release@oysbio -n file \
  -s oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS.sig < oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS
sha256sum -c oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS
```

`Good "file" signature for release@oysbio` and `OK` for the archive mean the package is the one OysBio published. After unpacking, check every file:

```bash
sha256sum -c SHA256SUMS          # Linux
shasum -a 256 -c SHA256SUMS      # macOS
```

On Windows, run `Get-FileHash bin\oysbio-windows-amd64.exe` and compare the result with the line in `SHA256SUMS`.

## 2. Requirements

| | Full node / RPC | Validator |
| --- | --- | --- |
| CPU / RAM | 2 cores, 4 GB | 4 cores, 8 GB |
| Disk | 100 GB SSD to start; the archive grows over time | Same |
| Network | Outbound TCP/UDP __P2P_PORT__ | Same, plus a fixed public IP |
| Clock | NTP running (chrony). Blocks from the future are rejected | **Required** |

## 3. Run a full node

```bash
cp node.env.example node.env          # set NAT=extip:<your public IP>, or NAT=any
./oysbio-node.sh init
./oysbio-node.sh start                # Ctrl+C stops it cleanly
./oysbio-node.sh info                 # in a second terminal
```

Windows: `Copy-Item node.env.example node.env`, then `.\oysbio-node.ps1 init`, `.\oysbio-node.ps1 start`, `.\oysbio-node.ps1 info`.

**Run it as a service on Linux:**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin oysbio   # once per machine
sudo cp -r . /opt/oysbio-node-__NETWORK__ && sudo chown -R oysbio:oysbio /opt/oysbio-node-__NETWORK__
sudo cp /opt/oysbio-node-__NETWORK__/linux/oysbio-node-__NETWORK__.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now oysbio-node-__NETWORK__
journalctl -u oysbio-node-__NETWORK__ -f
```

For an RPC node, set `ROLE=rpc`. Keep `HTTP_ADDR=127.0.0.1`, and put nginx or Caddy with HTTPS and a rate limit in front of ports __HTTP_PORT__/__WS_PORT__.

## 4. Become a validator

Validators are authorized partners. A new validator joins when **more than half of the current validators** vote for its address. The network can have any number of validators. Votes are cast on-chain and shown on the explorer's Validators page.

1. **Create your key** (it never leaves your server):
   ```bash
   cp node.env.example node.env     # ROLE=validator, NAT=extip:<your public IP>
   ./oysbio-node.sh init --validator
   ```
   This prints your **validator address** and **enode**.
2. **Back up** `data/keystore/` and `data/password.txt` offline. If you lose them, the validators must vote your address out and a new one in.
3. **Start the node** and let it sync: `./oysbio-node.sh start`, or the systemd service above. Until you are voted in, the log shows `unauthorized signer`; that is expected.
4. **Apply.** Send the address and enode to the OysBio team.
5. **Votes.** Each existing validator runs `./oysbio-node.sh vote add 0x<your address>`. Once more than half have voted, your node starts sealing blocks by itself. `./oysbio-node.sh info` then shows `validator, sealing blocks`.

Run **one validator key on one server only**. The same key on two machines at once splits the chain.

| Validators | Votes needed to add or remove one | Online needed for normal block time |
| --- | --- | --- |
| 1 | 1 | 1 |
| 2 | 2 | 2 |
| 3 | 2 | 2 |
| 4 | 3 | 3 |
| 5 | 3 | 3 |
| 7 | 4 | 4 |

With fewer validators online than the right-hand column, the chain keeps running in **fallback mode**: blocks are slower and count as final ("Safe" on the explorer) only after enough validators confirm them.

**For validators already in the set:**

| Task | Command |
| --- | --- |
| Vote a new validator in | `./oysbio-node.sh vote add 0x...` |
| Vote one out (lost key, leaving partner) | `./oysbio-node.sh vote remove 0x...` |
| Withdraw your vote | `./oysbio-node.sh vote discard 0x...` |
| See validators and votes in progress | `./oysbio-node.sh votes` |

A vote stays in your node's memory until you withdraw it. `vote` and `votes` drop votes that already took effect, so your node never casts an old vote again if the same address is later removed or added back. Run `./oysbio-node.sh votes` after a vote passes, and the OysBio monitor flags any vote that was not planned.
| Emergency halt, when OysBio asks (stop sealing, also after a restart) | `./oysbio-node.sh halt "reason"` |
| While halted, rewind to the block OysBio names | `./oysbio-node.sh rollback <block>` |
| End the halt | `./oysbio-node.sh resume` |

`./oysbio-node.sh info` also shows the **safe block**: the newest block a majority of validators has built on in two rounds (about 12 seconds behind the head in normal operation). Since release 1.0.2 the node never reorganises below it, and exchanges and payment services should treat only safe blocks as final (`eth_getBlockByNumber("safe")` on any node).

## 5. Security checklist for validators

- The validator key is unlocked while the node runs, so the validator role **never opens HTTP RPC**. Use a separate `rpc` node for APIs.
- Allow inbound TCP/UDP __P2P_PORT__ only from the peers you need, or run with `DISCOVERY=0` behind outbound-only rules.
- Keep the clock in sync (`chrony`), the OS patched, and SSH key-only.
- Watch `journalctl -u oysbio-node-__NETWORK__` and the explorer's `/api/health?strict=1`.

## Ports

| Port | Protocol | Purpose | Open to |
| --- | --- | --- | --- |
| __P2P_PORT__ | TCP + UDP | Peer-to-peer | Other nodes |
| __HTTP_PORT__ / __WS_PORT__ | TCP | JSON-RPC HTTP / WebSocket (`rpc` role only) | 127.0.0.1, behind a reverse proxy |

## Testnet and mainnet

OysBio publishes one package per network. Both use the same software but different chain IDs, genesis files and default ports, so a machine can run both from separate folders.

| Network | Package | Chain ID | Coin | P2P | RPC HTTP / WS |
| --- | --- | --- | --- | --- | --- |
| Testnet | `oysbio-node-__VERSION__-testnet` | 69798 | tOYS (no value) | 31303 | 9545 / 9546 |
| Mainnet | `oysbio-node-__VERSION__-mainnet` | 69797 | OYS | 30303 | 8545 / 8546 |

Create a separate validator key for each network and never copy a key from one to the other. Practise every step (sync, voting, upgrades) on the testnet first.

## Upgrades

Stop the node, replace `bin/`, `oysbio-node.*` and `network/` with the new package, and start again. The data folder stays, and chain settings from the new `network/genesis.json` are applied at start.

## Licence and source

`oysbio` is go-ethereum v1.13.15 with four patches:

- The client name.
- The Clique fallback rule that keeps the chain running with fewer validators.
- Backported security fixes and screening of p2p responses.
- The Clique safe block and a guard against reorganisations below it.

The program is free software under the **GNU GPL v3** (binary) and **LGPL v3** (libraries); see `COPYING` and `COPYING.LESSER`. The exact changes and build steps are in `source/`: the binaries rebuild byte-for-byte from the upstream tag and these patches (`source/BUILD.md`), and `sbom/` lists every component compiled in. This software comes with **no warranty**.
