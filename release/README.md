# OysBio node packages

This folder builds the node package that operators download, one package per network:
`oysbio-node-<version>-testnet` and `oysbio-node-<version>-mainnet`. Anyone can run a full node or an RPC node with
it, free and without an application; approved partners can become validators (a new validator joins when more than half
of the existing validators vote it in).

| Path | Content |
| --- | --- |
| `template/` | What goes into a package: `oysbio-node.sh` (Linux and macOS), `oysbio-node.ps1` (Windows), `node.env.example`, the operator README in English and Indonesian, the systemd unit, `source/BUILD.md` |
| `build-release.ps1` | Builds the binaries for five platforms, fills in the README, copies the genesis, peers, patches and licences, then writes `SHA256SUMS`, the archives and the signature |
| `allowed_signers` | The public release key in OpenSSH format, used to check the signature of every package |
| `make-tar.cjs` | Writes `.tar.gz` archives with Unix file modes from Windows |
| `networks/<network>/` | Per network: `peers.txt` (public seed nodes; none is listed yet, see below) and `release.json` (public RPC and explorer URLs) |

| Network | Chain ID | Coin | P2P | RPC HTTP / WS | Service |
| --- | --- | --- | --- | --- | --- |
| testnet | 69798 | tOYS (no value) | 31303 | 9545 / 9546 | `oysbio-node-testnet` |
| mainnet | 69797 | OYS | 30303 | 8545 / 8546 | `oysbio-node-mainnet` |

Ports, folders and service names differ, so one machine can run both networks.

**No public seed node yet.** While `peers.txt` is empty, a node outside the OysBio servers finds no peers. Start it from a daily
[snapshot](https://docs.oys.bio/snapshots): it checks every block up to there, and gets new blocks once it has a peer.

## Building a package

`build-release.ps1` runs in the OysBio build workspace: it also needs the patched go-ethereum source tree and the
upstream-audit and SBOM tools, which are not part of this repository. To rebuild and check the node binary yourself,
follow "Releases and reproducible builds" in the [top-level README](../README.md); the `node` job in CI does the same.

```powershell
.\build-release.ps1 -Version <version> -SigningKey <path to the offline release key>                  # both networks
.\build-release.ps1 -Version <version> -Network testnet -SigningKey <path to the offline release key>  # one network
```

The build refuses to run without the release key (`-Unsigned` exists for local tests only). Each
`<package>.SHA256SUMS` is signed into `<package>.SHA256SUMS.sig` and checked against `allowed_signers` straight away.
The release key is kept offline and is never part of this repository.

## Checking a download

Use the public key in [`allowed_signers`](allowed_signers) of this repository (fingerprint
`SHA256:eMWOy7sQUSHT80RwluM0fFHydHKF9ChIU9kvGbItBSs`, also published on oys.bio/security), not one served next to the
download. `SHA256SUMS` lists every file of a release; each package also has its own `<package>.SHA256SUMS`:

```bash
ssh-keygen -Y verify -f allowed_signers -I release@oysbio -n file -s SHA256SUMS.sig < SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
# one package only:
ssh-keygen -Y verify -f allowed_signers -I release@oysbio -n file -s oysbio-node-<version>-testnet.SHA256SUMS.sig < oysbio-node-<version>-testnet.SHA256SUMS
```

## Becoming a validator

The rules, the full guide and the application form are in
[OYS-BIO-VALIDATORS](https://github.com/OYSBIOCHAIN/OYS-BIO-VALIDATORS); the same in short is on
[oys.bio/validator-application](https://oys.bio/validator-application). Applications are for the Testnet today. The technical steps:

1. Download the package of the right network (practise on the Testnet first), run
   `oysbio-node.sh init --validator` (it makes the validator key and the seal key of the hybrid seal), start the node,
   let it sync, and send the validator address, the enode and `data/pqseal.pub.json` to OysBio. The keys are created on your own server and never leave it.
2. OysBio checks the operator and the agreement. One validator key runs on one server only; Testnet keys are never
   used on the Mainnet. Nodes check the hybrid seal against the public keys in the release, so OysBio publishes a
   release with the new public key from a set block before the vote.
3. The existing validators vote the address in (`oysbio-node.sh vote add 0x<address>`). The vote and the new validator
   appear on the Validators page of the explorer; the new validator starts sealing once more than half have voted.

A validator leaves the same way, with `vote remove 0x<address>`.

## Current release

Both networks run release 1.6.6 (Linux amd64 binary sha256
`531f10186af67431096ab01a0e99c986dc5c02e4232664b7506705cdb7bd12fe`): a second allocation change at Mainnet block 957,300 and
Testnet block 1,056,000 ([notes](notes/1.6.6.md)). 1.6.5 brought a stricter validator lock for hybrid finality and a
stricter `eth_estimateGas` for hybrid transactions ([notes](notes/1.6.5.md)). 1.6.3 brought
fixes in the transaction pool, the sync and the RPC interface ([notes](notes/1.6.3.md)). 1.6.2 added the hybrid seal key of a new Mainnet
validator ([notes](notes/1.6.2.md)) to 1.6.1, which brings hybrid accounts from Mainnet block 840,000 and Testnet block
920,000 ([notes](notes/1.6.1.md)); on the Testnet, 1.6.1 and 1.6.2 follow the same chain. 1.5.2 set the minimum
priority fee of every node to 1 gwei and keeps validators without peer discovery ([notes](notes/1.5.2.md)); 1.5.1 repaired the
validator lock ([notes](notes/1.5.1.md)). Hybrid finality runs from Mainnet block 730,000 and Testnet block 810,000
([notes](notes/1.5.0.md)). It also carries the private
vault of the Testnet from block 642,000, the one-time allocation change at Mainnet block
520,000 and Testnet block 612,800, the hybrid validator seal (ML-DSA-44 next to secp256k1) from Mainnet block 457,750 and
Testnet block 555,000 with the validators' public keys, and sends new blocks to every peer at once. Every node of both
networks needs 1.6.6.
The source is
published with each release as `oysbio-source-<version>.tar.gz` and rebuilds byte for byte with the command in the package's `source/BUILD.md`. The CI workflow of this repository does that for the newest release in
`notes/`, and rebuilds release 1.0.3 with the OysBio EVM extension (`f99e9ac8f3bf8408c27d59d3e70bf5cff06b62dd1015c3ebfe0f022980f17eaa`)
from go-ethereum v1.13.15 and the patches in `patches/`. The checksums of a release are signed with the OysBio release key in `release/allowed_signers`.

## Publishing a release on GitHub

The `Release` workflow (`.github/workflows/release.yml`) publishes a version that is already on
[docs.oys.bio/downloads](https://docs.oys.bio/downloads):

1. Write the notes in `release/notes/<version>.md`, including the sha256 of the Linux amd64 binary.
2. Push the tag `v<version>`, or run the workflow by hand (Actions, Release, Run workflow) with the version.

The workflow downloads every file of that version, checks it against its `SHA256SUMS`, refuses a Linux amd64 binary
whose sha256 is not the one in the notes, and attaches the files to the release. It builds nothing and uses no secret.
