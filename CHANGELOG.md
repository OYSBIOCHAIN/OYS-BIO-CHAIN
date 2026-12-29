# Changelog

Notable changes to OysBio Chain: the node, the network rules and the components in this repository. Dates are UTC+7
(WIB). The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Node and network rules

### 1.6.6 — 2026-12-29 (current on both networks, required)

- A second allocation change: at the end of Mainnet block 957,300 every node moved 1,160,001 OYS once, so that the vesting
  contracts hold round amounts: 1,000,000 from the team contract to the public sale contract, 160,000 of the validator
  staking rewards from their timelock into their vesting contract, and 1 from the multisig of the liquidity to the fee
  vault. At Testnet block 1,056,000 the same happened with 1,161 test coins. The total supply is still 100,000,000 OYS, no
  other account changed, and every vesting contract kept its dates. The list is in `params/oysbio_allocations.go`.
- Every node needs this release: older ones stop at Mainnet block 957,299 or Testnet block 1,055,999. A node that is
  upgraded late goes on by itself. The blocks are part of the fork ID.
- Linux amd64 binary sha256 `531f10186af67431096ab01a0e99c986dc5c02e4232664b7506705cdb7bd12fe`, rebuilt from
  `oysbio-source-1.6.6.tar.gz` ([notes](release/notes/1.6.6.md)).

### 1.6.5 — 2026-12-26

- The lock that a validator keeps for hybrid finality now carries a line (an epoch and a random number), in its database and
  in `oysbio-validator-lock.json` beside it. A database copy put back beside a lock of another line is no longer trusted: the
  validator then waits until it has followed enough of the chain before it seals again. A validator that updates keeps its
  lock, and older releases read the new file unchanged.
- From 1.6.4: `eth_estimateGas` refuses hybrid transactions (`0x50`) of a shape that no block accepts, such as a public key of
  the wrong length. Valid calls get the same figures as before.
- No rule about valid blocks, sealing or the `safe` block changes: it follows the same chain as 1.6.3. Linux amd64 binary sha256
  `743b35d10a1afe403e2d656f7ac68ebe94f537b5d420cc3266b73ab84eaafe84`, rebuilt from `oysbio-source-1.6.5.tar.gz`
  ([notes](release/notes/1.6.5.md)).

### 1.6.4 — 2026-12-25 (ran on the Testnet only, not published)

- The `eth_estimateGas` fix above. Everything in it is in 1.6.5.

### 1.6.3 — 2026-12-24

- Transaction pool: a hybrid transaction (`0x50`) that an earlier transaction of the same account made invalid (signed
  with the old key after a rotation, or a second enrolment) is dropped, and the later transactions of that account go back
  to the queue. The ML-DSA-44 signature of a new hybrid transaction is checked before the pool lock, and a pending one is
  not verified again at each block while the key of its account is unchanged.
- RPC: the sender of a pending transaction is recovered with the rules of the next block, so a hybrid transaction sent
  one block before the hybrid account block no longer shows the zero address.
- Sync: a peer that keeps offering a heavier chain the node refuses is disconnected after three such syncs and not used
  for a sync for ten minutes.
- No rule about valid blocks, sealing or the `safe` block changes; a node can go back to 1.6.2 (Mainnet) or 1.6.1
  (Testnet). Linux amd64 binary sha256 `f4d27e8d8eb295bc227c3f8e2fe7b65f27f477db69e0cc0dac80ea0772ac8eb3`, rebuilt from
  `oysbio-source-1.6.3.tar.gz` ([notes](release/notes/1.6.3.md)).

### 1.6.2 — 2026-12-24

- The ML-DSA-44 public key of a new Mainnet validator is added to the hybrid seal schedule of the Mainnet; the keys that
  have already sealed blocks stay unchanged. No fork block: the fork ID stays the same, and a node that updates from
  1.6.1 keeps its chain.
- Required on every Mainnet node: a node on 1.6.1 or older refuses the blocks the new validator seals. The new validator
  was voted in on 24 December 2026 at Mainnet block 798,073. A node that has run 1.6.2 must not go back to 1.6.1.
- No Testnet rule changes: 1.6.1 and 1.6.2 follow the same Testnet chain. Linux amd64 binary sha256
  `e09a65b09a4d0d58f4745b16dbc1d6cff65b0987d98101f5e3a721cffac05cbb`, rebuilt from `oysbio-source-1.6.2.tar.gz`
  ([notes](release/notes/1.6.2.md)).

### 1.6.1 — 2026-12-24

- Hybrid accounts, from Mainnet block 840,000 and Testnet block 920,000: a transaction of type `0x50` carries hybrid
  signatures (ECDSA + ML-DSA-44, FIPS 204), and an account can enrol an ML-DSA-44 public key with it. An enrolled account
  sends only hybrid transactions, and `ecrecover` returns no address for it, so permits and other off-chain secp256k1
  approvals of that account stop working. Enrolment is open on both networks; `oys_pqAccount` shows whether an account
  is enrolled.
- The block is part of the fork ID: every node needs 1.6.1 or later before the block of its network (on the Mainnet now
  1.6.2). A Mainnet node on 1.5.2 or older refuses the first block with a hybrid transaction; a Testnet node on 1.6.0
  stops at block 920,000 (1.6.0 had 1,200,000). A node upgraded late goes back to the block before the fork by itself.
- Overrides of these blocks on the Mainnet and the Testnet need `--override.oysbio-pqconfirm=<chain id>`. Rule in
  `core/oysbio_pqtx.go`, schedule in `params/oysbio_pqtx.go`. Linux amd64 binary sha256
  `526f3bf73228655e1fb7a19cc6fa50e4a33ba5f17b74f23ce1e675bc2e3425c0`, rebuilt from `oysbio-source-1.6.1.tar.gz`
  ([notes](release/notes/1.6.1.md)).

### 1.5.2 — 2026-12-23

- A release of the node package on the source of 1.5.1: the binaries are the same, byte for byte (Linux amd64 sha256
  `6ef9635ee5e7086e9a69908ed289af37b9bc48d7d07cf3bb40612cdec27add91`), rebuilt from `oysbio-source-1.5.2.tar.gz`
  ([notes](release/notes/1.5.2.md)).
- Minimum priority fee of 1 gwei on every node of both networks: `MIN_TIP_WEI=1000000000` by default, passed as
  `--txpool.pricelimit` and `--miner.gasprice`, so a lower tip is refused when it is sent instead of waiting in the pool.
- A validator always runs without peer discovery; a full or RPC node uses discovery only with `DISCOVERY=1` (the default is
  now 0). No rule about valid blocks, sealing or the `safe` block changes.

### 1.5.1 — 2026-12-23

- Repairs to the validator lock and the node around it: a lock that cannot be read makes a validator wait instead of
  starting without one, a lock file that cannot be used is never overwritten, `debug_confirmSafe` stores the lock first,
  a chain that passes the lock is refused while its block is missing, and peers on another chain are asked at most once a
  minute. The `finalized` tag answers with the `safe` block until a block is finalised. A post-quantum seal key file
  that others can read is refused. Built without cgo. No rule about valid blocks changes ([notes](release/notes/1.5.1.md)).

### 1.5.0 — 2026-12-20

- Hybrid finality, from Mainnet block 730,000 and Testnet block 810,000: the `safe` block goes on while validators are
  offline, as long as more than half of them seal. At most three validators make a block safe (more than half from six on),
  in two rounds as before. With three validators, one that sealed none of the last 40 blocks counts as absent and the other
  two are the quorum: the `safe` block pauses for about two minutes instead of stopping.
- Half of the validators or fewer make nothing safe by themselves; an operator who knows that the others are stopped can
  confirm a block with `debug_confirmSafe`. A chain with a newer safe block is chosen over one without it.
- The validator lock has a second copy beside the keystore (`oysbio-validator-lock.json`); `debug_validatorState` shows
  whether a validator is ready and `debug_startValidator` starts one that has lost its database. Changes of the validator
  set are voted on one at a time.
- No rule about valid blocks changes: older nodes (Mainnet 1.3.0 or later, Testnet 1.4.0) stay on the same chain. Every
  validator needs 1.5.0 before the block of its network.
- Rule in `core/oysbio_hybrid.go`, schedule in `params/oysbio_finality.go`. Linux amd64 binary sha256
  `92b01770c66cb33e1a9f5709a17917ac103774e6e4fcefe63f0863760c16fc95`, rebuilt from `oysbio-source-1.5.0.tar.gz`
  ([notes](release/notes/1.5.0.md)).

### 1.4.0 — 2026-12-15 (Testnet only)

- The private vault of the Testnet: from Testnet block 642,000 the account `0x4f797342696f2070726976617465207661756c74`
  belongs to the protocol, with no key and no code. Coins leave it only in numbered, chained batches that two of the three
  validator servers named in the release have signed, at most 1,000 tOYS or a quarter of the vault in 24 hours (never above
  50,000 tOYS), and any one of them can pause the batches for three days. Rule in `core/oysbio_vault.go`, schedule in
  `params/oysbio_vault.go`, part of the fork ID.
- Testnet nodes need 1.4.0 from block 642,000; a node on 1.3.1 stops at the first block after it that holds an operation of
  the vault and follows again once 1.4.0 runs on the same data folder. Mainnet nodes stay on 1.3.1: a vault schedule for
  chain ID 69797 is refused.
- Linux amd64 binary sha256 `2325a56aa3b6096db2b7b839516afcc44cff4cc879fd1278f22852b620e2db85`, rebuilt from
  `oysbio-source-1.4.0.tar.gz` ([notes](release/notes/1.4.0.md)).

### 1.3.1 — 2026-12-14

- The `safe` block tag never goes back when the set of validators changes. Right after a validator was voted in, the tag
  could fall to block 0 until the new validator had sealed twice; now it waits at the last safe block, also after a
  restart, and the node keeps refusing a reorganisation below it. New blocks still need the full quorum of the new set.
- A validator writes and sends one block per parent: a block that was filled again in the moment it was sealed is dropped
  instead of being sent as a second block at the same height.
- A node that starts with `--syncmode snap` no longer stops with an error when the sync is interrupted at the wrong moment.
- No chain rule changes: 1.3.1 and 1.3.0 follow the same chain.
- Linux amd64 binary sha256 `415a598338b72a2ced06de71230060bd5e5369fa35285b6d0c30eca765da515b`, rebuilt from
  `oysbio-source-1.3.1.tar.gz` ([notes](release/notes/1.3.1.md)).

### 1.3.0 — 2026-12-14

- One-time change of the OYS allocations: at the end of Mainnet block 520,000 (14 December 2026, 08:38:14 UTC) and Testnet
  block 612,800 (13 December 2026, 21:38:17 UTC) every node moves whole OYS between the vesting contracts of the genesis,
  16,000,000 on the Mainnet in five moves. The total supply stays 100,000,000 OYS; no other account, contract or release
  date changes. The list is in `params/oysbio_allocations.go` and is part of the fork ID.
- Every node of both networks needs 1.3.0: an older Mainnet node stops at block 519,999, an older Testnet node at block
  612,799.
- Linux amd64 binary sha256 `0011b7b4f41c858abeba075ff7f06476a692491146c8a01a4dfaad712f8a90b5`, rebuilt from
  `oysbio-source-1.3.0.tar.gz` ([notes](release/notes/1.3.0.md)).

### 1.2.1 — 2026-12-12

- Block propagation: a node sends a new block in full to all its peers, up to 16, at once; with more than 256 peers the
  square root rule of go-ethereum takes over again. Before, only the square root of the peers got the block and the
  others waited 500 ms after the announcement, so a validator with two to four peers often sealed a competing block
  that lost right away. No chain rule changes: 1.2.1 and 1.2.0 follow the same chain.
- Node package: `init --validator` also makes the seal key of the hybrid validator seal, and `start` and the systemd unit
  load it.
- Node package, Windows: the access list of the key files is set correctly under Windows PowerShell 5.1, so a validator
  can start there. `info` shows the node's state again (since 1.0.4 it printed empty values on Windows).
- Built with Go 1.27.5 (1.2.0: Go 1.27.4) and current `golang.org/x` and protobuf modules.
- Linux amd64 binary sha256 `e6d6ba916a1d2f0c7acc0764ae7307e121b1fe76e012f27f7c18b3b5875bdf93`, rebuilt from
  `oysbio-source-1.2.1.tar.gz` ([notes](release/notes/1.2.1.md)).

### 1.2.0 — 2026-12-12

- Hybrid validator seal on the Mainnet from block 457,750 (12 December 2026, 04:45:43 UTC): the ML-DSA-44 public
  keys of the three Mainnet validators ship in the release. Each validator made its key on its own server; only the
  public keys are published.
- The Testnet block moves from 568,000 to 555,000 (the Testnet head was below it when 1.2.0 was built, so no node
  rewinds). The Testnet carries both seals since that block, 11 December 2026, 21:27 UTC.
- The seal code is the same as in 1.1.0. Every node of both networks needs 1.2.0 before its network's block: an older
  Mainnet node stops at block 457,749, an older Testnet node at block 554,999.
- Linux amd64 binary sha256 `f6407a491e4b2d888259e5354a862456cad681bf558f75ce2b174ee62b8c1e4a`, rebuilt from
  `oysbio-source-1.2.0.tar.gz` ([notes](release/notes/1.2.0.md)).

### 1.1.0 — 2026-12-10

- Hybrid validator seal on the Testnet from block 568,000: every block carries an ML-DSA-44 seal (FIPS 204) of its
  validator next to the secp256k1 seal, and both must verify; the secp256k1 seal must also be in canonical form. The
  public key of the Testnet validator ships in the release. Every Testnet node needs 1.1.0 before that block.
- The Mainnet is not scheduled; 1.1.0 and 1.0.5 follow the same Mainnet chain. Includes the crash fix of 1.0.5.
- Linux amd64 binary sha256 `65f44f85fb21dab5e18011c691699078c71020828370a08db4e5b9ec3aa13305`, rebuilt from
  `oysbio-source-1.1.0.tar.gz` ([notes](release/notes/1.1.0.md)).

### 1.0.5 — 2026-12-10

- Crash fix in Clique header verification: when a batch of headers from a peer contained one that failed
  verification, the node still checked the next header against it, and some malformed headers made the verifier
  panic. The node now refuses the rest of the batch with the first header's error. Found by two independent reviews.
- No chain rule changes. Installed the same day on every node of both networks, the validators one at a time.
- Linux amd64 binary sha256 `1539c552f87a162786e21bd51dc0fcd80d60d814464917e6e5dcf4e35a2bf851`, rebuilt from
  `oysbio-source-1.0.5.tar.gz` ([notes](release/notes/1.0.5.md)).

### 1.0.4 — 2026-12-02

- Fee vault: from Mainnet block 184,000 and Testnet block 289,000 every gas fee goes to the fee vault contract and
  nothing is burned.
- Linux amd64 binary sha256 `3e798e230df79fcd799e706387d2e2677d1582b5596c6f16a40d96a0bd12265c`
  ([notes](release/notes/1.0.4.md)).

### 1.0.3 + OysBio EVM extension — 2026-11-28

- Added PUSH0 (EIP-3855), MCOPY (EIP-5656), TLOAD and TSTORE (EIP-1153) to the London rules, using the unchanged
  go-ethereum implementations (`patches/evm-ext/`).
- Activated on the Testnet at block 147,100 (00:32) and on the Mainnet at block 57,000 (13:47:53). Every block before
  those is unchanged.
- Not included: blob opcodes, the Cancun change to SELFDESTRUCT (EIP-6780), the initcode size limit (EIP-3860).
- Consensus, sealing, Safe finality and networking code are byte-identical to 1.0.3.
- Linux amd64 binary sha256 `f99e9ac8f3bf8408c27d59d3e70bf5cff06b62dd1015c3ebfe0f022980f17eaa`, reproducible from
  this repository (checked by CI).

### Mainnet validator set — 2026-11-28

- A third validator joined the Mainnet at block 57,885. A block is safe once all three validators have sealed on top
  of it, in two rounds.

### 1.0.3 — 2026-11-22

- A block is safe once a BFT quorum of validators (3 of 4) has sealed on top of it, in two rounds.
- Validators lock on the blocks they confirm and never seal on, or move to, a chain without them.
- Reproducible build: the same binary from upstream go-ethereum plus the published patches on Windows and Linux.

### 1.0.2 — 2026-11-21

- Reorg guard: nodes refuse any chain switch that would undo a safe block (closes a back-dated fork by a single
  validator).
- Standard JSON-RPC `safe` block tag.

### 1.0.1 — 2026-11-20

- Security fixes from go-ethereum releases after v1.13.15 backported, including the remote crash CVE-2026-22862.
- Peer-to-peer responses screened before decoding; the unused snap protocol disabled.
- Built with Go 1.27.4 and updated dependencies.

### 1.0.0 — 2026-11-20 (withdrawn)

- First OysBio node: go-ethereum v1.13.15 with the Clique fallback rule (a validator may seal after 3 + 6 seconds when
  the others are silent). Withdrawn the same day and replaced by 1.0.1.

### Mainnet genesis — 2026-11-26

- Official Mainnet genesis (chain ID 69797): 100,000,000 OYS created in genesis, all of it held by vesting contracts
  and Safe multisig wallets (3 of 4 signatures); treasury and ecosystem funds move only through a 48-hour timelock;
  no block reward.

## Private transfers (optional trial)

### Deposits without a fixed end — 2026-12-23

- The Treasury timelock changed one rule of the Mainnet vault: deposits no longer stop on 1 June 2027. The end of the trial is
  announced on [oys.bio/announcements](https://oys.bio/announcements) before deposits stop. Every other rule is unchanged, also
  the limit of 100,000 OYS.

### A fee on withdrawals — 2026-12-20

- Since 20 December 2026, 12:00 UTC, 5% of every private withdrawal goes to the fee vault of the network, and the other 95%
  to the address that the withdrawal names. The page shows both amounts before anything is confirmed. Adding coins and
  private transfers have no such fee.
- One withdrawal or transfer form can take many receivers, typed or from a file (CSV or text).

### Mainnet trial — 2026-12-17

- `OysBioPrivateVault` 1.0.0 at `0x1a0F22d8BF6542006d4011925B016489992d2817` on the Mainnet (block 587,770, verified). It holds
  the coins of the optional private transfers on [app.oys.bio/shielded](https://app.oys.bio/shielded): at most 100,000 OYS,
  from 1 OYS a deposit, deposits until 1 June 2027. The trial ends before the release of 1 July 2027.
- Coins leave it only in numbered, chained batches that all three validator servers have signed, and in 24 hours at most
  10,000 OYS or a quarter of the vault, whichever is more, never above 50,000 OYS. Any one of the three can pause the batches for three days. Its
  owner, the 48-hour timelock of the Treasury Safe, can change the three signers and the limits after that delay. It cannot
  take coins out by itself; new signers could, after the 48 hours in which everybody can see the change.
- It is an ordinary contract: no node release and no chain rule belongs to it. Nothing else on the Mainnet needs it, and it
  is not offered in every country.
- Private from the public, the explorer and the validators. Not anonymous: an offline disclosure key can open a single
  transfer when the law requires it.
- Reviewed internally (revision 11.4), not externally audited. How it works, what can go wrong and what it does not
  protect from: [docs.oys.bio/private-transactions](https://docs.oys.bio/private-transactions).

## OysBio Names

### OysBioNames 1.6.0 — 2026-12-24

- Short names for wallets, such as `yourname`: 5 to 10 characters of `a-z` and `0-9`. A name is optional. `OysBioNames` 1.6.0 is on
  the Mainnet at `0xa459cb73a9b8d8d8201b989647585EEA740C9245` (block 791,704) and on the Testnet at
  `0x6983f4C0054Bb241FF9FA9460A9633C3bBaD5BFd` (block 897,645), both verified. It has no owner, no pause and no upgrade.
- The first name of a wallet is free and needs no coins: the wallet signs and the OysBio relay sends it. It lasts 365 days and
  renews free for the address that registered it. Each further name costs 1,000 OYS once and never expires.
- Every name is an ERC-721 token. Names registered on the Mainnet since 23 December 2026 with the contract before it (1.5.0) were
  copied at the deployment, with the same holders, expiry dates and primary names.
- Page: [app.oys.bio/names](https://app.oys.bio/names). For developers: [docs.oys.bio/names](https://docs.oys.bio/names).

## OysBio Mail

### Open — 2026-12-25

- [email.oys.bio](https://email.oys.bio) gives a wallet that holds an OysBio name the address `name@oys.bio`. A letter between two
  OysBio mailboxes is encrypted in the sender's browser and kept on the Mainnet through the `OysBioChat` contract. Guide:
  [docs.oys.bio/mail](https://docs.oys.bio/mail).

## OysBio Chat

### OysBioChat 1.0.0 — 2026-12-21

- `OysBioChat` 1.0.0 on the Mainnet at `0x577560e8de875c80d0Cc69f85d147A380377fd68` (block 707,970) and on the Testnet at
  `0x19e974916bc8fC45DF746aFd141D7eBBd6b2A4bC` (block 813,729), both verified. It writes messages into the chain as
  events: nobody, OysBio included, can change or delete one afterwards. No owner, no fee, no upgrade, no pause; it holds
  no coins.
- `send(to, data)` names both addresses, and coins sent with it go to the receiver in the same call. `post` and
  `postMany` name no address: a relay can put sealed messages on the chain for its users, and each app tries its own key
  to find the ones for its owner.
- `setKey` publishes the chat key of an address. Apps find messages without an index by walking back from `lastIn`,
  `lastOut` and `lastSealed`.
- The Chat page of the app (app.oys.bio/chat) and the Messages tab of the explorer use it. Internal review only (Foundry
  tests with fuzzing, mutants, and tests of the relay against a local chain).

## OysBio DeFi

### NFT market version 3 — 2026-12-27

- `OysBioNFTMarketV3` 3.0.0 replaces version 2 on both networks: Mainnet `0x187716Bb743fBF184D88efE7f635Ed627b45F24E` (block
  902,134), Testnet `0xF2c3d460fd90941d7ae25b7de77F09C64AD51e34` (block 1,007,472), both verified.
- A purchase names the listing the buyer saw. When the seller has changed the listing since, or has released a listed OysBio
  name and registered it again, the purchase is refused and the buyer keeps the payment.
- A listing on version 2 does not move: its seller lists again, and can always cancel the old one. The fee (2%, at most 5%), the
  royalty limit (10%) and the admin do not change.
- For integrations: `buy` needs the `listingId`; `@oysbio/sdk` 0.5.0 or later does this.

### Fees to the fee vault — 2026-12-23

- The protocol part of the swap fee (0.05%) and the fee of the NFT market go to the fee vault of the Mainnet
  (`0x842f1B0B10b44E374d8A80dd9faC17542908794C`) instead of the Treasury.

### NFT market version 2 — 2026-12-13

- `OysBioNFTMarketV2` 2.0.0 replaces `OysBioNFTMarket` 1.2.0 on both networks; [nft.oys.bio](https://nft.oys.bio) and the
  Market page use it. The guardian Safe (3 of 4 signatures on the Mainnet) can stop new listings and sales at once; only
  the 48-hour Treasury timelock starts the market again. Cancelling and withdrawing always work.
- A listing keeps the market fee and the creator royalty of the moment it was made. A later rise of either does not
  reach that sale; a later cut does.
- The fee (2%, at most 5%), the royalty limit (10%) and the admin do not change. Version 1 was never used on the
  Mainnet. On the Testnet, list again anything that was for sale.
- For integrations: the getter `listings` returns `seller, expires, feeBps, royaltyBps, price` (version 1: `seller, price,
  expires`). Functions for users and the events `Listed`, `Cancelled` and `Sold` are unchanged.

### Portfolio and market prices — 2026-12-02

- The Portfolio page of the app (app.oys.bio/portfolio): what an address holds on OysBio Chain, Ethereum, Base,
  Arbitrum, OP Mainnet, BNB Chain and Robinhood Chain, valued at market prices in one of ten currencies, with how the
  total moved in 24 hours and 7 days at today's balances.
- `GET /api/prices` (coin prices from CoinGecko, cached a minute; only the list of coins is sent) and
  `GET /api/portfolio?address=` (balances read live from each chain, Mainnet only, with limits per visitor and in
  total). OYS has no market price until an OysBio DeFi pool pairs it with a stablecoin.

### Mainnet and Testnet — 2026-11-29

- A token exchange and an NFT market on [app.oys.bio](https://app.oys.bio): Trade, Swap, Liquidity and Market. On the
  Mainnet the Bridge page reports status only; no Mainnet bridge is open.
- The exchange is Uniswap V2 (core 1.0.1, periphery 1.1.0-beta.0) with three recorded edits: the pool token is
  "OysBio DeFi LP" (OYS-LP), the wrapped coin is WOYS, and the router carries the init code hash of the edited pair
  (`contracts/vendor/uniswap-v2/`). The swap fee is 0.30%, of which 0.05% goes to the Treasury.
- `OysBioNFTMarket` 1.2.0: fixed-price ERC-721 sales for the native coin. The NFT stays with the seller until it is
  sold, a sale completes only if the buyer owns the NFT afterwards, and only an approval of that single NFT counts.
  Fee 2% (at most 5%), creator royalty (ERC-2981) up to 10%.
- On the Mainnet every admin and fee role is the 48-hour Treasury timelock; the deployer keeps no role. Addresses
  are in `chain/<network>/contracts.json` (`swap`, `market`) and on [oys.bio/contracts](https://oys.bio/contracts).
- Internal security review revision 8.0: 17 problems found and fixed before the Mainnet deployment. Not an
  external audit.

## Bridge

### One Bridge page — 2026-12-28

- The bridge is one page of the exchange site: [dex.oys.bio/bridge](https://dex.oys.bio/bridge), and
  [dex.oys.bio/testnet/bridge](https://dex.oys.bio/testnet/bridge) for the Testnet. app.oys.bio/bridge sends visitors there. On
  the Mainnet it bridges between other chains; no bridge into or out of OysBio Chain is open there.

### Several signatures on the Testnet bridge — 2026-12-24

- Each side of the bridge between the Testnet and Sepolia accepts a message only with enough signatures of the OysBio bridge
  validators (a multisig ISM), so no single key can sign alone. OysBio runs all of them, and the bridge carries test funds only.

### Testnet bridge and smart routing — 2026-11-29

- A bridge between the OysBio Testnet and Sepolia (the Ethereum test network) on the official Hyperlane 12.3.0
  contracts: Sepolia test ETH is locked on Sepolia and the same amount is issued on the Testnet as sepETH; sending it
  back burns it and releases the ETH. One OysBio validator per chain signs and an OysBio relayer delivers, so this
  bridge is custodial in effect and carries test funds only. Addresses are in `chain/testnet/contracts.json` (`bridge`).
- Smart routing on [app.oys.bio/testnet/bridge](https://app.oys.bio/testnet/bridge): value moves into or out of any
  OysBio DeFi token, and every pool path is priced. Going out, `OysBioSwapBridge` (`contracts/src/OysBioSwapBridge.sol`)
  swaps into sepETH and bridges it in one transaction; it has no owner, no upgrade path and no fee, and keeps nothing
  between transfers. Coming in, the sepETH is swapped once it has arrived.
- The Mainnet bridge is not open: it needs validators run by independent operators, an external audit and a legal
  review first.
- Internal security review revision 8.3: 173 findings in total, none critical. Not an external audit.

### Private payments and OysBio Intents (Testnet) — 2026-11-29

- OysBio Intents, payments from a signed quote: `OysBioIntents`
  (source on the Testnet explorer) is a settlement ledger where signed payloads (EIP-712, or ERC-1271 for
  contracts) move balances only when, token by token, what is given equals what is taken; `OysBioIntentDeposits`
  makes a one-time deposit address from the terms of a quote. A
  deposit address can only swap at or above the quoted minimum and deliver as the terms say (paid out, bridged to
  Sepolia, or deposited into the privacy pool), or send everything to the refund address after the deadline. Neither
  contract has an owner. Addresses are in `chain/testnet/contracts.json` (`intents`).
- The Private page on [app.oys.bio/testnet/private](https://app.oys.bio/testnet/private): one private balance in the
  privacy pool, sent, swapped into another token or bridged to Sepolia through the relayer, and topped up with any
  listed token or with ETH from Sepolia. The page recomputes every deposit address from its quote before it sends
  anything. The solver is run by OysBio from its own inventory.
- Testnet only, with test funds. Internal security review revision 8.6; not an external audit.

### Solver hardening and second audit pass — 2026-11-30

- The solver of the Testnet private payments no longer reserves inventory for quotes nobody has paid, takes no trade
  below a smallest value (it pays the gas of every settlement and refund), limits the quotes that wait for a deposit,
  refuses malformed requests with a clear answer, and checks that a refund address or recipient can receive the coin
  before it quotes. The Testnet bridge and the solver now export metrics, with alerts.
- A second full pass of the internal security review (revision 8.7) repeated every test suite and the checks of both
  networks. The validator registry (`chain/mainnet/validators.json`) now carries the date the third validator joined.
- A third pass the same day (revision 8.8): the solver checks every refund address and refunds a coin sent to a
  deposit address by mistake, and the Private and Privacy pages check the contract addresses the explorer names against
  addresses built into the page.

### Bridge between other chains and the fourth audit pass — 2026-11-30 and 2026-12-01

- The Testnet private payments run in router mode since 30 November: each deposit address swaps through the OysBio
  DeFi pools itself (`OysBioRouterDeposits`), so nobody holds an inventory.
- [app.oys.bio/bridge](https://app.oys.bio/bridge) bridges between other chains on the Mainnet. The Bridge tab asks
  Relay, Across, deBridge and Intents at once and shows what arrives, the cost and the time; the Private bridge
  tab uses the confidential swaps of Intents. Before the wallet signs, the page checks each answer against the
  router contracts built into it, the asset, the amount, the value and the addresses. OysBio holds no funds of the
  users; its fee is 2%.
- A fourth pass of the internal security review (revision 8.9): Across answers are decoded and checked in full on the
  usual paths, a route without a price is never marked best, and the Bridge page offers to pay a deposit only while
  nothing has arrived and keeps the deposit address in view.

### Eighth audit pass — 2026-12-02

- An eighth pass of the internal security review (revision 9.3) of everything live: both servers, the public sites and
  RPC, the chain, the contracts, every test suite and the GitHub repositories.
- `ws` 8.23.1 everywhere (GHSA-37g9-w4hg-h9qr, fixed in 8.23.0): the public RPC gateway's WebSocket server used 8.22.0,
  which queues an automatic pong for every ping even when the client stops reading. viem 2.58.8 still pins ws 8.21.0,
  so every package lifts it with an npm `overrides` entry; the browser builds do not change.
- Market prices: a 24-hour or 7-day change of -100% or less is treated as unknown, so no total divides by zero.

### Stats, token approvals, ENS names and a Sourcify API — 2026-12-02

- Explorer **Stats** page (`/stats`, `GET /api/chainstats?days=7|30|90|365|all`): transactions a second, block time and
  gas now; per UTC day blocks, transactions by kind, fees and the burned base fee, gas, active and new addresses, new
  and verified contracts, token transfers and new tokens; the window against the one before it; top gas spenders,
  gas-heavy contracts, busiest contracts and most moved tokens.
- **Token approvals** in Tools (`/revoke` on the app): every ERC-20 allowance and "all items" approval of an address with
  what is allowed now, and a Revoke button for its owner. `GET /api/address/<address>/approvals` now carries the current
  allowance, the token and the spender's name.
- **ENS names**: an address without an OysBio label shows its primary ENS name (read on Ethereum, forward-checked,
  ENSIP-15 normal form only), and the search takes ENS names (`GET /api/ens/names`, `GET /api/ens/resolve`).
- **Sourcify API v2** on the explorer (`/api/sourcify`): `forge verify-contract --verifier sourcify --verifier-url
  https://explorer.oys.bio/api/sourcify/` and Hardhat's Sourcify option verify with the explorer's own verifier.
- oys.bio: *Add to wallet* switches the wallet when it knows the network, connects first if the wallet asks for it,
  and only then adds the network.

### Seventh audit pass — 2026-12-01

- A seventh pass of the internal security review (revision 9.2) of the changes of the day: the NFT market look, the
  Connect wallet fix on app.oys.bio and OysBio Wallet 0.6.2.
- OysBio Wallet 0.6.3 binds every site request to the network it was asked on (see below).
- The NFT, DEX and app sites retry their network settings up to four times before falling back to the explorer.
- Connect wallet on app.oys.bio opens the list of wallets right under the button when there are several, and says so
  when there is none.
- `linux/web-update.sh` keeps the newest five rollback copies of the site and of the explorer page.

### Mainnet audit pass — 2026-12-01

- A sixth pass of the internal security review (revision 9.1) focused on the Mainnet: every contract read back from
  the chain, consensus over the last 3,000 blocks, the public RPC (replay protection, limits) and both servers.
- The twelve Safes written into block 0 are verified on the explorer (SafeProxy 1.4.1).
- New contract `OysBioGrantVesting`: equal monthly parts like the genesis vesting, revocable once by the grantor (what
  is due stays with the beneficiary), with tests, fuzzing and mutation tests. Not deployed yet.

### NFT and DEX sites and the fifth audit pass — 2026-12-01

- The NFT market has its own site, [nft.oys.bio](https://nft.oys.bio) (the Testnet under `/testnet`): collections with
  rankings, traits and rarity, item pages with a checkout that shows where the money goes, accounts and activity.
- The exchange moved to [dex.oys.bio](https://dex.oys.bio): Trade, Swap, Bridge and Liquidity, open before a wallet is
  connected. Old addresses on app.oys.bio and the explorer redirect there.
- A fifth pass of the internal security review (revision 9.0): the Bridge page no longer logs a script error, the
  market API refuses query values named like built-in object keys, the token page reads an ERC-20 without transfers
  from the chain, and a dry run of `linux/setup-proxy.sh` no longer prints the metrics token.

## Post-quantum work

Hybrid accounts and the hybrid validator seal are part of the node: see 1.6.1 and 1.2.0 above. The contracts below started on the
Testnet; since 22 December 2026 OysBio Wallet (0.10.7) also offers the quantum vault on the Mainnet, as an optional trial for small
amounts. They are audited internally; an external audit will be commissioned once funding is available.

### OysBioQuantumGuard 0.1.0 — 2026-12-10

- `contracts/src/OysBioQuantumGuard.sol`: a transaction guard for Safe 1.4.1. A Safe that names an
  OysBioQuantumVault and sets the guard runs a Safe transaction only after the vault has approved that exact
  transaction (its EIP-712 hash, used once). The owners and the threshold sign as before. No owner, no upgrade; one
  guard serves many Safes.
- A guarded Safe may have no module and no fallback handler (both act without a Safe transaction), and the guard may
  not be one of its owners: checked when the vault is named and after every approved transaction.
- If the vault is lost, the owners sign a removal announcement (EIP-712, checked by the Safe, no Safe nonce used);
  after the delay fixed at deployment the Safe may remove the guard. The vault can stop an announcement at any time.
- Three internal reads found 1 critical, 1 high, 2 medium and 6 low issues, among them a gas refund the owners'
  keys alone could take from the Safe; each was shown by a test and fixed before deployment.
- Deployed on the Testnet at `0x32ce168ed28702bf45f5335fa951d6f508d6a66b` (block 494,821, removal delay 1 day),
  source verified (exact match). Trial: a Safe's transfer was refused without the vault, ran after its approval, and
  the vault stopped an announced removal.
- Testnet only: not audited. No Mainnet change.

### OysBioQuantumVault 0.1.1 — 2026-12-09

- Fix from an internal read: `execute` no longer copies the called contract's return data, so a contract that
  returns or reverts with a very large buffer cannot make a signed call revert for good (which would have left the
  vault on a key whose signature is public). `execute` now returns `success` only. Foundry test with a 400 kB
  return-data bomb added.
- Deployed on the Testnet at `0xc28b2757d7002e2ebef7abcf7dcc74480a6d753e` (block 489,859), source verified (exact
  match); two signed transfers made with keys 0 and 1. The 0.1.0 vault was emptied with its key 2 and retired.

### OysBioQuantumVault 0.1.0 — 2026-12-09

- `contracts/src/OysBioQuantumVault.sol`: a wallet contract whose only key is a Winternitz one-time signature
  (w = 16, 67 hash chains, keccak256, salted and position-tweaked). Each signed message names the next key; the vault
  switches to it before making the call, also when the call fails. No owner, no upgrade, no delegatecall.
- Deployed on the Testnet at `0xd284910271129321944c171049121b3caedaba2f` (block 480,855), source verified (exact
  match); two signed transfers made with keys 0 and 1 (about 205,000 to 225,000 gas each).
- Testnet only: the contract has had an internal review and tests, not an external audit. No Mainnet change.

## OysBio Wallet

Since 0.7.5 the changes of the wallet are in its own repository:
[OYS-BIO-EXTENSIONS, CHANGELOG.md](https://github.com/OYSBIOCHAIN/OYS-BIO-EXTENSIONS/blob/main/CHANGELOG.md).

### 0.7.4 — 2026-12-09

- Quantum vault fixes from an internal read: the journal keeps the highest key ever used, so a key never signs
  twice even if its record is pruned or an RPC reports an older state; journal writes run one at a time; before a
  key's first signature the wallet looks for a signature of that key already made public from another browser or
  device and offers to send that one instead; the testnet's genesis block is part of the vault keys; a transfer is
  signed only by the vault the review showed; the call's minimum gas follows its estimate. Uses OysBioQuantumVault
  0.1.1 (vaults made by 0.7.3 have other addresses).

### 0.7.3 — 2026-12-09

- Quantum vault on the Testnet: the vault above, made from the recovery phrase (one master per network) and deployed
  through CreateX, so the same 12 words give the same vault on any computer. A journal keeps each one-time key to a
  single transfer. Source and notes in OYSBIOCHAIN/OYS-BIO-EXTENSIONS.

### 0.7.2 — 2026-12-03

- Fixes of the ninth internal review: Send, Swap and Revoke bound to the reviewed network, answers only to the page
  that asked, full Across and deBridge decoding, a one-second hold on Confirm.

### 0.7.1 — 2026-12-02

- A site that is not connected and asks to switch to a network the wallet knows (an *Add to wallet* button, for
  example on oys.bio) now gets a "Switch network?" screen: the user decides, and the site still sees no address. It
  used to end in "This site is not connected". A connected site switches as before.

### 0.7.0 — 2026-12-02

- Values in money: each balance shows its value at the market price and its 24-hour move, and the card at the top
  shows the total on the network in use with how much it moved today.
- Settings › Show values in: US dollar, rupiah, euro, Singapore dollar, ringgit, yen, pound, Australian dollar, yuan
  or won.
- Prices come from CoinGecko through the OysBio explorer; only the list of coins is asked for, never an address.
  Test coins have no value; OYS shows "No market price yet".

### 0.6.3 — 2026-12-01

- A transaction or token request from a site stays bound to the network it was asked on. If the wallet moves to
  another network while the confirmation is open, the screen says so, Confirm is locked and nothing is sent: the site
  has to ask again.
- A transaction whose `chainId` is not the network of the wallet is refused (error -32602).
- The network menu links only to `https` block explorers.

### 0.6.2 — 2026-12-01

- A network picker in a sheet: search, the networks, custom networks and test networks (which can be hidden), with a
  menu per network to edit its RPC, open its block explorer or remove it.
- Each built-in network shows its own logo, bundled in the extension (source and trademark note in
  `src/icons/CHAIN-LOGOS.txt`).

### 0.6.1 — 2026-12-01

- Only a connected site can switch the network of the wallet; other sites get the standard answer 4100.
- A network you add cannot take the name of a built-in network.
- Bridge: an amount being typed is kept while balances load, the form is cleared after a transfer is sent, and Across
  answers are decoded and checked in full on the usual paths before the wallet signs.

### 0.6.0 — 2026-11-30

- Bridge between chains inside the wallet: Relay, Across, deBridge and Intents are asked at once and shown with
  what arrives, the cost and the time. Before signing, the wallet checks the answer of the router: the contract built
  into the wallet, the asset, the amount, the addresses and the value. A token is approved for exactly the amount.
- Private: the confidential swap of Intents, with the quote checked against the signature of Intents.

### 0.5.0 — 2026-11-30

- Ethereum, Base, Arbitrum One, OP Mainnet, BNB Smart Chain and Robinhood Chain built in; add any EVM network and
  change the RPC of any network (HTTPS, or HTTP to a node on your own computer only).

### 0.4.1 and 0.4.2 — 2026-11-30

- A Bridge screen with the status of the private bridge, opened in the OysBio app.

### 0.4.0 — 2026-11-29

- Swap through OysBio DeFi on both networks, and wrap or unwrap OYS (WOYS). The quote comes from the router on
  chain; the router, factory and WOYS addresses are built into the wallet, and an explorer naming other contracts is
  refused.
- A token is approved for exactly the amount of the swap. A swap that would move the price by more than 15% is not
  sent.

### 0.3.4 — 2026-11-28

- Several wallets: create another wallet (a new recovery phrase) or import one; each wallet has its own accounts, and
  one password opens all of them. Settings show every recovery phrase.
- Import a private key from an Ethereum keystore file (JSON, version 3: scrypt or pbkdf2), with the file's own
  password. The file and its password are not stored.
- The full OYS BIO CHAIN logo in the header and on the welcome and unlock screens; accounts grouped by wallet; the
  buttons at the bottom of a screen stay in view on long screens.

### 0.3.3 — 2026-11-28

- OYS BIO CHAIN logo, icons and coin picture.
- Send screen: 25%, 50%, 75% and Max fill the amount from the balance; for OYS, Max keeps a reserve for the network fee.
- ERC-1155 items: Max fills the number held.

### 0.3.2 — 2026-11-27

- Token pictures from the explorer.

### 0.3.1 — 2026-11-25

- QR code on Receive, ERC-1155 sends, NFT pictures stored outside the chain fetched through the explorer, a full list
  of token permissions to revoke.

## Contracts

- 2026-12-28: `OysBioHealthPool` 1.0.0 on the Testnet only (`0x775492B65720726921047f97B25B32CeFcE9D4E9`, block 1,017,156,
  verified). For every 1 tOYS of staking reward really paid it records 0.25 tOYS as owed to health programmes; the staker keeps the
  whole reward. Recorded is not paid in, and only the 48-hour timelock pays out. A trial with test coins: nothing of it is on the
  Mainnet.
- 2026-12-28: [Slither](contracts/SLITHER.md) reads every contract in `contracts/src` on each push and pull request; each result is
  listed with its reason, and anyone can run the same check.
- 2026-12-26: `OysBioMining` 1.2.0 was deployed again on the Mainnet with a lower limit per round
  (`0x4b1a41495784cAd420cdb46BA377f140b7621C22`, block 849,645, verified). Mining on the Mainnet is closed until Network Launch.
- 2026-12-25: `OysBioPay` 1.0.0, payments in OYS with a reference, used by oysbio.com: Mainnet
  `0x33127A76F6F5f213E0366599fFF35E394e618af7` (block 840,479), Testnet `0xb18e35B6748aDcE7c29843793c1c05AFB0615F01` (block 945,952).
- 2026-12-24: Multi-Send 3.0 (`OysBioMultiSenderV3`) on both networks: Mainnet `0xa45efCe96CBD2bba3C5eaD5C55F9FcDFBC3a3d4a` (block
  789,525), Testnet `0xFaEBF9c9955C712Dc1E802eb5C07aAE04858c616`. A token that arrives short, for example one with a fee on transfer,
  reverts the whole batch. Version 2 stays deployed.
- 2026-12-24: `OysBioWoysUnwrapper` 1.0.0 turns WOYS back into OYS for a Safe (Mainnet `0xA6c89086C77FA8039B15B77E4b435950c0EB7d54`),
  and `OysBioShieldedAnchor` 1.0.0 records the state of the private transfers on the chain, where every wallet can compare it
  (Mainnet `0x5bE375ec24c660085100DE723FDa465eCe66bbdC`).
- 2026-12-12: the deposit address factories of OysBio Intents (`OysBioRouterDeposits`, `OysBioIntentDeposits`,
  `OysBioRemoteDeposits`) execute only for one relayer, fixed when the factory is deployed; a refund after the deadline
  stays open to anyone. Before, anyone could execute a paid deposit address, choose the swap path and keep the
  difference between the quoted minimum and the market. The relayer also sends its own limit for each swap, never below
  the quote's minimum. The Testnet runs `OysBioRouterDeposits` `0xa49582aabd5ef4124bc058aa4a7e9d72df6fdd34` since block
  576,260. The two
  retired factories stay verified on the Testnet explorer; their quotes are only refunded. Testnet only; tested on a
  local OysBio chain, with Foundry fuzz tests and a mutation run (14 of 14 caught).
- 2026-11-30: `OysBioRouterDeposits` (the router mode of OysBio Intents) added, with tests on a local OysBio chain
  (`test/router-deposits.test.mjs`) and Foundry fuzz tests (`foundry/test/RouterDeposits.t.sol`); built for the paris EVM.
- 2026-11-29: OysBio Intents contracts added (see above), with tests on a local OysBio chain (`test/intents.test.mjs`)
  and a Foundry invariant and fuzz suite (`foundry/test/Intents.t.sol`); built for the paris EVM with OpenZeppelin 5.4.0.
- 2026-11-29: OysBio DeFi contracts added (see above), with Foundry tests, invariants and a mutation run for the NFT
  market (`foundry/mutation-market.mjs`) and integration tests for the exchange (`test/swap.test.mjs`).
- 2026-11-28: the Foundry suite and the integration tests run in CI on every change.
- Deployed addresses and verification status are kept in `chain/<network>/contracts.json`.
