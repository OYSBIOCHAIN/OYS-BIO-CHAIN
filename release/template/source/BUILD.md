# Building `oysbio` from source

`oysbio` is go-ethereum v1.13.15 (commit c5ba367e) with the patches in this folder:

| Patch | Change |
| --- | --- |
| `oysbio-branding.patch` | Client name `oysbio` |
| `oysbio-clique-fallback.patch` | `clique.fallbackDelay`: a validator that sealed recently may seal again once no block has arrived for `period + fallbackDelay` seconds, so the chain keeps running with fewer than half of the validators online. Includes `consensus/clique/fallback_test.go` |
| `oysbio-security.patch` | Security backports from geth 1.16.8 and 1.16.9 (ECIES and secp256k1: CVE-2026-22862, CVE-2026-26315, CVE-2026-26314), screening of p2p responses before decoding (CVE-2026-26313 mitigation, `eth/protocols/eth/screen.go`), removal of the memsize debug handler, and upgraded dependencies. Includes tests |
| `oysbio-reorg-guard.patch` | The Clique "safe" block (the newest block a majority of validators sealed or built on), published as the JSON-RPC `safe` block tag, and a fork-choice guard: the node never reorganises below its safe block. Stops one validator from replacing confirmed blocks with a back-dated fork. Also makes a sync with a refused fork end (`eth/downloader/downloader.go`). Includes `consensus/clique/safe_test.go` |
| `oysbio-2026-11-bft-safe.patch` | The safe block needs a BFT quorum of validators (n - floor((n-1)/3): 3 of 4) in each of its two rounds, and a validator locks on the block whose second round it seals: it never signs on, or reorganises to, a chain without that block (stored in the chain database; an operator rewind with `debug_setHead` clears it). With 4 validators one faulty validator cannot make two conflicting blocks safe. Includes tests in `consensus/clique/safe_test.go` |

Requirements: Go 1.27.4 and git. With Go 1.21 or newer installed, `GOTOOLCHAIN=go1.27.4` downloads that toolchain automatically.

```bash
git -c core.autocrlf=false -c core.eol=lf clone --depth 1 --branch v1.13.15 https://github.com/ethereum/go-ethereum.git
cd go-ethereum
git rev-parse HEAD        # must print c5ba367eb6232e3eddd7d6226bfd374449c63164
git -c core.autocrlf=false -c core.eol=lf apply ../oysbio-branding.patch ../oysbio-clique-fallback.patch ../oysbio-security.patch ../oysbio-reorg-guard.patch ../oysbio-2026-11-bft-safe.patch
export GOTOOLCHAIN=go1.27.4
go test ./consensus/clique/ ./crypto/ecies/ ./eth/protocols/eth/
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags '-s -w' -o oysbio-linux-amd64 ./cmd/geth
sha256sum oysbio-linux-amd64   # compare with bin/oysbio-linux-amd64 in SHA256SUMS and build-info.json
```

**Reproducible build.** The binaries in this package were built exactly this way, from a fresh clone of the upstream tag with these patches. The same commands give a byte-for-byte identical binary on Linux, macOS or Windows, for every `GOOS`/`GOARCH` in the package. Two details matter: the checkout must keep upstream's line endings (`core.autocrlf=false`, `core.eol=lf`; Git on Windows otherwise writes CRLF, which changes the Go build ID), and the toolchain must be exactly Go 1.27.4 with `CGO_ENABLED=0`. `build-info.json` lists the upstream commit, the SHA-256 of each patch and binary, and the source tree hash. `../sbom/` holds a CycloneDX SBOM for each binary (every Go module compiled in, plus the patches it carries).
