param(
    [string]$Version = '1.0.0',
    [string[]]$Network = @('testnet', 'mainnet'),
    [string]$OutDir = '',
    [string]$NetworksDir = '',
    [switch]$SkipBuild,
    [string]$SigningKey = '',
    [string]$AllowedSigners = '',
    [switch]$Unsigned
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Src = Join-Path $Root 'src\go-ethereum'
$Tpl = Join-Path $PSScriptRoot 'template'
if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot 'dist' }
if (-not $NetworksDir) { $NetworksDir = Join-Path $PSScriptRoot 'networks' }
if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$') { throw "Invalid version: $Version" }
$Network = @($Network | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$Signers = if ($AllowedSigners) { (Resolve-Path $AllowedSigners).Path } else { Join-Path $PSScriptRoot 'allowed_signers' }
$SignerId = 'release@oysbio'
if (-not $Unsigned) {
    if (-not $SigningKey) { throw 'Release packages must be signed: pass -SigningKey <release private key> (or -Unsigned for a local test).' }
    if (-not (Test-Path $SigningKey)) { throw "Release key not found: $SigningKey" }
    if (-not (Get-Command ssh-keygen -ErrorAction SilentlyContinue)) { throw 'ssh-keygen (OpenSSH) not found.' }
    if (-not (Test-Path $Signers) -or -not (Select-String -Path $Signers -Pattern "^$([regex]::Escape($SignerId)) ssh-" -Quiet)) {
        throw "$Signers does not hold the release public key yet ($SignerId ssh-ed25519 AAAA...). See release\README.md."
    }
}
foreach ($n in $Network) {
    if ($n -notmatch '^[a-z0-9-]+$' -or -not (Test-Path (Join-Path $Root "chain\$n\network.json"))) { throw "Unknown network: $n" }
}
New-Item -ItemType Directory -Force $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path

if (-not (Test-Path $Src)) { throw "No source at $Src. Run scripts\build.ps1 once first." }
$auditJson = Join-Path $OutDir 'upstream-audit.json'
New-Item -ItemType Directory -Force $OutDir | Out-Null
& node (Join-Path $Root 'security\upstream-audit.mjs') --check --json $auditJson
if ($LASTEXITCODE -ne 0) { throw 'src\go-ethereum differs from upstream + patches (see the output above). Release cancelled.' }
$audit = Get-Content -Raw $auditJson | ConvertFrom-Json
$BuildSrc = Join-Path $Root 'security\build\source'

$targets = @('linux/amd64', 'linux/arm64', 'darwin/amd64', 'darwin/arm64', 'windows/amd64')
$binCache = Join-Path $OutDir ".bin\$Version"
if (-not $SkipBuild) {
    New-Item -ItemType Directory -Force $binCache | Out-Null
    Push-Location $BuildSrc
    try {
        $env:CGO_ENABLED = '0'
        if (-not $env:GOTOOLCHAIN) { $env:GOTOOLCHAIN = 'go1.27.4'; $setToolchain = $true }
        foreach ($t in $targets) {
            $os, $arch = $t.Split('/')
            $file = Join-Path $binCache "oysbio-$os-$arch$(if ($os -eq 'windows') { '.exe' })"
            Write-Host "Build $t ..."
            $env:GOOS = $os; $env:GOARCH = $arch
            go build -trimpath -ldflags '-s -w' -o $file ./cmd/geth
            if ($LASTEXITCODE -ne 0) { throw "go build failed for $t" }
        }
    } finally {
        Pop-Location
        Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED -ErrorAction SilentlyContinue
        if ($setToolchain) { Remove-Item Env:GOTOOLCHAIN -ErrorAction SilentlyContinue }
    }
}
if (@(Get-ChildItem $binCache -File -ErrorAction SilentlyContinue).Count -ne $targets.Count) { throw "Binaries missing in $binCache. Run without -SkipBuild." }

$notes = @{
    testnet = @{
        en = '> **Public test network.** tOYS has no value and cannot be exchanged for $OYS. The testnet may be reset with notice; a reset ships a new package with a new genesis.'
        id = '> **Jaringan uji publik.** tOYS tidak bernilai dan tidak bisa ditukar dengan $OYS. Testnet bisa di-reset dengan pemberitahuan; reset disertai paket baru dengan genesis baru.'
    }
    mainnet = @{
        en = '> **Mainnet**, the production network of $OYS. The genesis block is final and never changes.'
        id = '> **Mainnet**, jaringan produksi $OYS. Blok genesis final dan tidak pernah berubah.'
    }
}

$built = @()
foreach ($n in $Network) {
    $netDir = Join-Path $NetworksDir $n
    $net = Get-Content -Raw (Join-Path $Root "chain\$n\network.json") | ConvertFrom-Json
    $genesis = Join-Path $netDir 'genesis.json'
    $sample = $false
    if (-not (Test-Path $genesis)) {
        $genesis = Join-Path $Root "chain\$n\genesis.json"
        $sample = $true
        if (-not (Test-Path $genesis)) { throw "No $n genesis (release\networks\$n\genesis.json or chain\$n\genesis.json)." }
        Write-Warning "[$n] uses the DEV genesis of this PC ($genesis). This package is only a SAMPLE: do not share it."
    }
    $g = Get-Content -Raw $genesis | ConvertFrom-Json
    if ([long]$g.config.chainId -ne [long]$net.chainId) { throw "[$n] genesis chain ID ($($g.config.chainId)) differs from network.json ($($net.chainId))." }
    $urls = if (Test-Path (Join-Path $netDir 'release.json')) { Get-Content -Raw (Join-Path $netDir 'release.json') | ConvertFrom-Json } else { $null }
    $launch = if ($n -eq 'mainnet') { 'Published at Network Launch' } else { 'Published when the testnet opens' }
    $rpcUrl = if ($urls -and $urls.rpcUrl) { $urls.rpcUrl } else { $launch }
    $explorerUrl = if ($urls -and $urls.explorerUrl) { $urls.explorerUrl } else { $launch }

    $name = "oysbio-node-$Version-$n"
    $out = Join-Path $OutDir $name
    if (Test-Path $out) { Remove-Item -Recurse -Force $out }
    New-Item -ItemType Directory -Force (Join-Path $out 'bin'), (Join-Path $out 'network'), (Join-Path $out 'linux'), (Join-Path $out 'source') | Out-Null
    $out = (Get-Item $out).FullName
    Copy-Item (Join-Path $binCache '*') (Join-Path $out 'bin')

    $extra = $g.extraData -replace '^0x', ''
    $validators = [int](($extra.Length - 64 - 130) / 40)
    $period = [int]$g.config.clique.period
    $fallback = if ($g.config.clique.fallbackDelay) { [int]$g.config.clique.fallbackDelay } else { 0 }
    Copy-Item $genesis (Join-Path $out 'network\genesis.json') -Force
    $peersFile = Join-Path $netDir 'peers.txt'
    $peerHeader = "# Public $($net.name) nodes to connect to first, one enode per line.`n# Format: enode://<128 hex>@<ip>:$($net.ports.p2p)`n"
    $peers = if (Test-Path $peersFile) { (Get-Content $peersFile | Where-Object { $_ -match '^enode://' }) -join "`n" } else { '' }
    [IO.File]::WriteAllText((Join-Path $out 'network\peers.txt'), $peerHeader + $peers + "`n")
    if (-not $peers) { Write-Warning "[$n] peers.txt is empty: partner nodes will not know where to connect. Fill in $peersFile." }

    $note = if ($notes.ContainsKey($n)) { $notes[$n] } else { @{ en = ''; id = '' } }
    $fill = [ordered]@{
        '__VERSION__' = $Version; '__NETWORK__' = $n; '__NAME__' = $net.name; '__CHAIN_ID__' = "$($g.config.chainId)"
        '__SYMBOL__' = $net.symbol; '__PERIOD__' = "$period"; '__FALLBACK_TOTAL__' = "$($period + $fallback)"
        '__GENESIS_VALIDATORS__' = "$validators"; '__RPC_URL__' = $rpcUrl; '__EXPLORER_URL__' = $explorerUrl
        '__P2P_PORT__' = "$($net.ports.p2p)"; '__HTTP_PORT__' = "$($net.ports.http)"; '__WS_PORT__' = "$($net.ports.ws)"
        '__NETWORK_NOTE_EN__' = $note.en; '__NETWORK_NOTE_ID__' = $note.id
    }
    function Copy-Text([string]$from, [string]$to) {
        $t = [IO.File]::ReadAllText($from) -replace "`r`n", "`n"
        foreach ($k in $fill.Keys) { $t = $t.Replace($k, $fill[$k]) }
        if ($t -match '__[A-Z_]+__') { throw "Unfilled placeholder in $(Split-Path -Leaf $from): $($Matches[0])" }
        [IO.File]::WriteAllText($to, $t)
    }
    Copy-Text (Join-Path $Tpl 'oysbio-node.sh') (Join-Path $out 'oysbio-node.sh')
    Copy-Text (Join-Path $Tpl 'oysbio-node.ps1') (Join-Path $out 'oysbio-node.ps1')
    Copy-Text (Join-Path $Tpl 'node.env.example') (Join-Path $out 'node.env.example')
    Copy-Text (Join-Path $Tpl 'README.md') (Join-Path $out 'README.md')
    Copy-Text (Join-Path $Tpl 'README.id.md') (Join-Path $out 'README.id.md')
    Copy-Text (Join-Path $Tpl 'linux\oysbio-node.service') (Join-Path $out "linux\oysbio-node-$n.service")
    Copy-Text (Join-Path $Tpl 'source\BUILD.md') (Join-Path $out 'source\BUILD.md')
    foreach ($p in Get-ChildItem (Join-Path $Root 'patches') -Filter '*.patch') { [IO.File]::WriteAllText((Join-Path $out "source\$($p.Name)"), ([IO.File]::ReadAllText($p.FullName) -replace "`r`n", "`n")) }
    foreach ($l in @('COPYING', 'COPYING.LESSER')) { Copy-Item (Join-Path $Src $l) (Join-Path $out $l) -Force }

    New-Item -ItemType Directory -Force (Join-Path $out 'sbom') | Out-Null
    $binInfo = [ordered]@{}
    foreach ($b in Get-ChildItem (Join-Path $out 'bin') -File) {
        $plat = $b.BaseName -replace '^oysbio-', ''
        & node (Join-Path $Root 'security\sbom.mjs') --binary $b.FullName --version $Version --out (Join-Path $out "sbom\oysbio-$plat.cdx.json") | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "SBOM failed for $($b.Name)" }
        $binInfo["bin/$($b.Name)"] = (Get-FileHash $b.FullName -Algorithm SHA256).Hash.ToLower()
    }
    $buildInfo = [ordered]@{
        version   = $Version
        upstream  = [ordered]@{ repo = 'https://github.com/ethereum/go-ethereum'; tag = 'v1.13.15'; commit = $audit.commit }
        patches   = $audit.patches
        sourceTree = [ordered]@{ files = $audit.files; sha256 = $audit.treeHash; note = 'sha256 of "<file sha256>  <path>" lines, CRLF folded to LF, see security/upstream-audit.mjs' }
        toolchain = 'go1.27.4'
        build     = 'CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" ./cmd/geth (GOOS/GOARCH per binary), LF checkout'
        binaries  = $binInfo
        reproduce = 'node security/repro.mjs --compare <package bin folder> --targets linux/amd64,windows/amd64 (OysBio repository), or source/BUILD.md'
    }
    [IO.File]::WriteAllText((Join-Path $out 'source\build-info.json'), ($buildInfo | ConvertTo-Json -Depth 5) + "`n")

    $sums = Get-ChildItem $out -Recurse -File | Where-Object { $_.Name -ne 'SHA256SUMS' } | Sort-Object FullName | ForEach-Object {
        $rel = $_.FullName.Substring($out.Length + 1).Replace('\', '/')
        "{0}  {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $rel
    }
    [IO.File]::WriteAllText((Join-Path $out 'SHA256SUMS'), ($sums -join "`n") + "`n")

    Push-Location $OutDir
    try {
        foreach ($f in @("$name.zip", "$name.tar.gz")) { if (Test-Path $f) { Remove-Item $f -Force } }
        tar -a -cf "$name.zip" $name
        node (Join-Path $PSScriptRoot 'make-tar.cjs') $name "$name.tar.gz"
        if ($LASTEXITCODE -ne 0) { throw 'Creating the tar.gz failed' }
        $arch = Get-ChildItem "$name.zip", "$name.tar.gz" | ForEach-Object { "{0}  {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name }
        [IO.File]::WriteAllText((Join-Path $OutDir "$name.SHA256SUMS"), ($arch -join "`n") + "`n")
        $sig = "$name.SHA256SUMS.sig"
        if (Test-Path $sig) { Remove-Item $sig -Force }
        if (-not $Unsigned) {
            & ssh-keygen -q -Y sign -f $SigningKey -n file "$name.SHA256SUMS"
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path $sig)) { throw "Signing $name.SHA256SUMS failed" }
            cmd /c ('ssh-keygen -Y verify -f "{0}" -I {1} -n file -s "{2}" < "{3}"' -f $Signers, $SignerId, $sig, "$name.SHA256SUMS") | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "Signature $sig does not match $Signers" }
        }
    } finally { Pop-Location }

    $built += [pscustomobject]@{
        Network = $n; Package = $name; ChainId = $g.config.chainId; Validators = $validators
        Ports = "p2p $($net.ports.p2p), rpc $($net.ports.http)/$($net.ports.ws)"; Sample = $sample; Peers = @($peers -split "`n" | Where-Object { $_ }).Count
    }
}

Write-Host ''
Write-Host "Output in $OutDir"
foreach ($b in $built) {
    $tag = if ($b.Sample) { '  (SAMPLE: DEV genesis, do not share)' } else { '' }
    Write-Host ("  {0,-34} chain ID {1}, {2} validator genesis, {3} peer, {4}{5}" -f $b.Package, $b.ChainId, $b.Validators, $b.Peers, $b.Ports, $tag)
}
if ($Unsigned) { Write-Host 'UNSIGNED (-Unsigned): this package is only for a local test, do not share it.' -ForegroundColor Yellow }
else { Write-Host "Signed: <package>.SHA256SUMS.sig, verified with $Signers ($SignerId)." }
