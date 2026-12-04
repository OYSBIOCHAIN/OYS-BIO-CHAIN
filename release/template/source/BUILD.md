# Build `oysbio` __VERSION__ from source

The binaries in `bin/` are built from `oysbio-source-__VERSION__.tar.gz` (commit `__COMMIT__`), published with this release on https://docs.oys.bio/downloads. `build-info.json` next to this file lists the SHA-256 of the source archive and of each binary.

Requirements: Go __GO__ exactly, and `tar`. With Go 1.21 or newer installed, `GOTOOLCHAIN=__GO__` downloads that toolchain by itself.

```bash
curl -fsSLO https://docs.oys.bio/downloads/__VERSION__/oysbio-source-__VERSION__.tar.gz
sha256sum oysbio-source-__VERSION__.tar.gz       # equals "source.sha256" in build-info.json
tar -xzf oysbio-source-__VERSION__.tar.gz && cd oysbio-source-__VERSION__
export GOTOOLCHAIN=__GO__ CGO_ENABLED=0
go test ./params/ ./consensus/clique/
GOOS=linux GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags '-s -w' -o oysbio-linux-amd64 ./cmd/geth
sha256sum oysbio-linux-amd64                     # equals bin/oysbio-linux-amd64 in ../SHA256SUMS
```

The same command with another `GOOS`/`GOARCH` (`linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, output `.exe`) gives the other binaries, byte for byte, on Linux, macOS or Windows. What matters: Go exactly __GO__, `CGO_ENABLED=0`, `-trimpath -buildvcs=false -ldflags '-s -w'`, and source files kept as they are in the archive (extract with `tar`; a tool that turns LF line endings into CRLF changes the build).
