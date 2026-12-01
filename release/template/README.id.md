# Node OysBio Chain __VERSION__: __NAME__

OysBio Chain adalah jaringan Proof of Authority yang kompatibel dengan EVM, dengan koin native **$OYS**. Paket ini menjalankan node di Linux, macOS, atau Windows dalam salah satu dari tiga peran:

| Peran | Fungsi | Siapa yang menjalankan |
| --- | --- | --- |
| `fullnode` | Menyimpan salinan penuh chain yang sudah diverifikasi | Siapa saja |
| `rpc` | Full node yang juga melayani JSON-RPC untuk wallet dan aplikasi | Partner yang butuh API sendiri |
| `validator` | Menyegel blok setelah alamatnya disetujui lewat vote para validator | Partner resmi |

| Jaringan | Nilai |
| --- | --- |
| Nama | __NAME__ |
| Chain ID | __CHAIN_ID__ |
| Koin | __SYMBOL__, 18 desimal |
| Konsensus | Clique Proof of Authority dengan fallback signing OysBio |
| Waktu blok | __PERIOD__ detik, sekitar __FALLBACK_TOTAL__ detik saat validator online kurang dari separuh |
| Validator di genesis | __GENESIS_VALIDATORS__ |
| RPC publik | __RPC_URL__ |
| Explorer | __EXPLORER_URL__ |

__NETWORK_NOTE_ID__

Isi paket sama seperti di `README.md` (bagian *Package contents*).

## 1. Cek unduhan

Setiap rilis disertai `oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS` dan tanda tangannya (`.SHA256SUMS.sig`). Ambil kunci rilis OysBio (`allowed_signers`) dari website OysBio, bukan dari server unduhan, lalu periksa tanda tangan dan arsip sebelum dibuka:

```bash
ssh-keygen -Y verify -f allowed_signers -I release@oysbio -n file \
  -s oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS.sig < oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS
sha256sum -c oysbio-node-__VERSION__-__NETWORK__.SHA256SUMS
```

Kalau muncul `Good "file" signature for release@oysbio` dan arsip `OK`, paket itu asli dari OysBio. Setelah dibuka, cek semua file: di Linux `sha256sum -c SHA256SUMS`, di macOS `shasum -a 256 -c SHA256SUMS`. Di Windows, bandingkan hasil `Get-FileHash bin\oysbio-windows-amd64.exe` dengan baris di `SHA256SUMS`.

## 2. Kebutuhan server

| | Full node / RPC | Validator |
| --- | --- | --- |
| CPU / RAM | 2 core, 4 GB | 4 core, 8 GB |
| Disk | SSD 100 GB untuk awal; data archive terus bertambah | Sama |
| Jaringan | Keluar TCP/UDP __P2P_PORT__ | Sama, ditambah IP publik tetap |
| Jam | NTP aktif (chrony). Blok dari "masa depan" ditolak | **Wajib** |

## 3. Menjalankan full node

```bash
cp node.env.example node.env          # isi NAT=extip:<IP publik>, atau NAT=any
./oysbio-node.sh init
./oysbio-node.sh start                # Ctrl+C untuk berhenti dengan bersih
./oysbio-node.sh info                 # di terminal kedua
```

Di Windows: `Copy-Item node.env.example node.env`, lalu `.\oysbio-node.ps1 init`, `.\oysbio-node.ps1 start`, dan `.\oysbio-node.ps1 info`.

Untuk menjalankan sebagai service di Linux, ikuti langkah systemd di `README.md` (unit ada di `linux/oysbio-node-__NETWORK__.service`). Untuk node RPC, isi `ROLE=rpc`, biarkan `HTTP_ADDR=127.0.0.1`, lalu pasang nginx atau Caddy dengan HTTPS dan rate limit di depannya.

## 4. Menjadi validator

Validator adalah partner resmi. Validator baru bergabung setelah **lebih dari separuh validator yang ada** memberi vote untuk alamatnya. Jumlah validator tidak dibatasi. Semua vote tercatat di chain dan terlihat di halaman Validators explorer.

1. **Buat kunci.** Kunci ini tidak pernah meninggalkan server Anda.
   ```bash
   cp node.env.example node.env     # ROLE=validator, NAT=extip:<IP publik>
   ./oysbio-node.sh init --validator
   ```
   Perintah ini mencetak **alamat validator** dan **enode**.
2. **Backup** `data/keystore/` dan `data/password.txt` secara offline. Kalau hilang, alamat lama harus di-vote keluar, lalu alamat baru di-vote masuk.
3. **Jalankan node** dan tunggu sampai sinkron. Selama belum di-vote, log menampilkan `unauthorized signer`; itu normal.
4. **Daftar.** Kirim alamat dan enode ke tim OysBio.
5. **Vote.** Setiap validator lama menjalankan `./oysbio-node.sh vote add 0x<alamat Anda>`. Begitu lebih dari separuh sudah vote, node Anda mulai menyegel blok dengan sendirinya. `./oysbio-node.sh info` lalu menampilkan `validator, sealing blocks`.

**Satu kunci validator hanya untuk satu server.** Kunci yang sama jalan di dua mesin sekaligus akan membuat chain bercabang.

| Jumlah validator | Vote untuk menambah/menghapus | Online untuk blok normal |
| --- | --- | --- |
| 1 | 1 | 1 |
| 2 | 2 | 2 |
| 3 | 2 | 2 |
| 4 | 3 | 3 |
| 5 | 3 | 3 |
| 7 | 4 | 4 |

Kalau validator yang online lebih sedikit dari kolom kanan, chain tetap jalan dalam **mode fallback**: blok lebih lambat, dan baru dianggap final ("Safe" di explorer) setelah cukup banyak validator mengonfirmasi.

**Perintah untuk validator yang sudah aktif:**

| Tugas | Perintah |
| --- | --- |
| Tambah validator | `vote add 0x...` |
| Hapus validator | `vote remove 0x...` |
| Batalkan vote | `vote discard 0x...` |
| Lihat validator dan vote yang berjalan | `votes` |

Vote tersimpan di memori node sampai dibatalkan. `vote` dan `votes` membuang vote yang sudah terlaksana, supaya node Anda tidak memberi vote lama lagi kalau alamat yang sama nanti dikeluarkan atau dimasukkan lagi. Jalankan `./oysbio-node.sh votes` setelah sebuah vote lolos; monitor OysBio menandai vote yang tidak direncanakan.
| Halt darurat, kalau diminta OysBio (berhenti menyegel, juga setelah restart) | `halt "alasan"` |
| Saat halt, mundurkan node ke blok yang ditentukan OysBio | `rollback <blok>` |
| Akhiri halt | `resume` |

`info` juga menampilkan **blok safe**: blok terbaru yang sudah dibangun di atasnya oleh mayoritas validator dalam dua putaran (normalnya sekitar 12 detik di belakang head). Sejak rilis 1.0.2, node tidak pernah reorg di bawah blok itu. Exchange dan layanan pembayaran sebaiknya hanya menganggap blok safe sebagai final (`eth_getBlockByNumber("safe")` di node mana pun).

## 5. Keamanan validator

- Kunci validator dalam keadaan unlocked selama node jalan, jadi peran validator **tidak pernah membuka HTTP RPC**. Untuk API, pakai node `rpc` terpisah.
- Port __P2P_PORT__ hanya untuk peer yang diperlukan.
- Jam harus sinkron, OS di-update, dan SSH hanya dengan kunci.
- Pantau `journalctl -u oysbio-node-__NETWORK__ -f` dan `/api/health?strict=1` di explorer.

## Testnet dan mainnet

OysBio merilis satu paket per jaringan. Software-nya sama, tapi chain ID, genesis, dan port default-nya berbeda, jadi satu mesin bisa menjalankan keduanya dari folder terpisah.

| Jaringan | Paket | Chain ID | Koin | P2P | RPC HTTP / WS |
| --- | --- | --- | --- | --- | --- |
| Testnet | `oysbio-node-__VERSION__-testnet` | 69798 | tOYS (tanpa nilai) | 31303 | 9545 / 9546 |
| Mainnet | `oysbio-node-__VERSION__-mainnet` | 69797 | OYS | 30303 | 8545 / 8546 |

Buat kunci validator terpisah untuk tiap jaringan, dan jangan pernah menyalin kunci dari satu jaringan ke jaringan lain. Latih semua langkah (sinkron, vote, upgrade) di testnet dulu.

## Lisensi

`oysbio` adalah go-ethereum v1.13.15 dengan empat patch: nama client, aturan fallback Clique, perbaikan keamanan yang di-backport beserta penyaringan respons p2p, dan blok safe Clique dengan penjaga reorg. Lisensinya **GNU GPL v3** (binary) dan **LGPL v3** (library); lihat `COPYING` dan `COPYING.LESSER`. Perubahan dan cara build ada di folder `source/`: binary bisa dibangun ulang dari tag upstream dan patch ini dengan hasil yang sama persis (`source/BUILD.md`), dan `sbom/` berisi daftar semua komponen di dalam binary. Perangkat lunak ini **tanpa garansi**.
