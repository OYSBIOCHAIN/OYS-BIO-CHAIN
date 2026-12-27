# Node OysBio Chain __VERSION__: __NAME__

Paket ini menjalankan node __NAME__ (chain ID __CHAIN_ID__) di Linux, macOS atau Windows: full node, node RPC publik, atau validator. Panduan lengkap ada di **https://docs.oys.bio** (bahasa Inggris): Run a node, Run a validator, Sentry architecture, Seed nodes and snapshots.

__NETWORK_NOTE_ID__

| Jaringan | |
| --- | --- |
| Nama | __NAME__ |
| Chain ID | __CHAIN_ID__ |
| Koin | __SYMBOL__, 18 desimal |
| Waktu blok | __PERIOD__ detik |
| RPC publik | __RPC_URL__ |
| Explorer | __EXPLORER_URL__ |
| Port P2P | __P2P_PORT__, TCP dan UDP |
| Port RPC (peran `rpc`) | __HTTP_PORT__ HTTP, __WS_PORT__ WebSocket, di 127.0.0.1 |

## 1. Cek unduhan

Bandingkan arsip dengan checksum di https://docs.oys.bio/downloads, lalu cek setiap file setelah diekstrak:

```bash
sha256sum -c oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS --ignore-missing
tar -xzf oysbio-node-__VERSION__-__NETWORK__.tar.gz && cd oysbio-node-__VERSION__-__NETWORK__
sha256sum -c SHA256SUMS            # macOS: shasum -a 256 -c SHA256SUMS
```

## 2. Jalankan node

```bash
cp node.env.example node.env       # ROLE, NAT dan peer; lihat komentar di file
./oysbio-node.sh init              # folder data dengan blok genesis
./oysbio-node.sh start             # di depan layar; Ctrl+C menghentikan dengan rapi
./oysbio-node.sh info              # di terminal kedua: blok, safe block, peer
```

Windows: `Copy-Item node.env.example node.env`, lalu `.\oysbio-node.ps1 init`, `.\oysbio-node.ps1 start`, `.\oysbio-node.ps1 info`.

Node terhubung ke seed node di `network/peers.txt` dan ke `EXTRA_PEERS`. Selama belum ada seed node publik di file itu, node menampilkan `peers: 0`: ia memegang chain sampai snapshot yang diimpor dan menerima blok baru begitu punya peer. Agar tidak sinkron dari genesis, impor snapshot chain dulu: `./oysbio-node.sh import <file>` (lihat Seed nodes and snapshots di docs.oys.bio). Setiap blok di snapshot tetap dieksekusi dan dicek.

Sebagai service di Linux: lihat `linux/oysbio-node-__NETWORK__.service` dan bagian yang sama di `README.md`.

## 3. Validator

Validator adalah mitra resmi; validator yang ada memilih validator baru. Aturan dan pendaftarannya ada di https://github.com/OYSBIOCHAIN/OYS-BIO-VALIDATORS (bahasa Inggris). Baca **Run a validator** dan **Sentry architecture** di docs.oys.bio sebelum mulai: mesin validator tidak pernah membuka HTTP RPC, hanya menerima peer dari sentry-nya dan validator lain, dan satu kunci hanya berjalan di satu server. `init --validator` juga membuat kunci segel untuk segel validator hybrid (`data/pqseal.key`, tidak pernah dibagikan) dan kunci publiknya `data/pqseal.pub.json`, yang dikirim ke OysBio bersama alamat dan enode; `start` memuat kunci segel dengan sendirinya.

## 4. Upgrade

Setiap node harus menjalankan rilis yang mengenal setiap upgrade jaringan sebelum bloknya. Rilis ini membawa jadwal lengkap kedua jaringan: ekstensi EVM (mainnet blok 57.000, testnet blok 147.100), fee vault (mainnet blok __FEEVAULT_MAINNET__, testnet blok __FEEVAULT_TESTNET__), segel validator hybrid (457.750 dan 555.000), perubahan alokasi (520.000 dan 612.800), private vault testnet (642.000), finalitas hybrid (730.000 dan 810.000) dan akun hybrid yang opsional (840.000 dan 920.000). Untuk upgrade: hentikan node, ganti `bin/`, `oysbio-node.*` dan `network/` dengan paket baru, lalu jalankan lagi. Folder data tetap.

## Lisensi dan source

`oysbio` adalah go-ethereum v1.13.15 dengan perubahan OysBio, perangkat lunak bebas di bawah **GNU GPL v3** dan **GNU LGPL v3** (lihat `COPYING` dan `COPYING.LESSER`). Source lengkap rilis ini: `oysbio-source-__VERSION__.tar.gz` di https://docs.oys.bio/downloads (commit `__COMMIT__`); `source/BUILD.md` membangun ulang binary ini persis sama byte demi byte. Tanpa garansi.
