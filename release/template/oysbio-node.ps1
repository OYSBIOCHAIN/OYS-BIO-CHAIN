<#
  OysBio Chain node for Windows, __NAME__ (__NETWORK__, chain ID __CHAIN_ID__): run a full node,
  a public RPC node, or a validator.

    .\oysbio-node.ps1 init [-Validator]       prepare the data folder (and a validator key)
    .\oysbio-node.ps1 start                   run the node in this window (Ctrl+C stops it cleanly)
    .\oysbio-node.ps1 import <file>           with the node stopped: import a chain snapshot (.rlp or .rlp.gz)
    .\oysbio-node.ps1 info                    block, peers, validator status, address and enode
    .\oysbio-node.ps1 vote add|remove 0x..    validators only: vote to add or remove a validator
    .\oysbio-node.ps1 votes                   validators and votes in progress
    .\oysbio-node.ps1 console                 JavaScript console on the running node
    .\oysbio-node.ps1 halt "reason"           validators, emergency: stop sealing, also after a restart
    .\oysbio-node.ps1 rollback <block>        emergency, while halted: rewind this node to <block>
    .\oysbio-node.ps1 resume                  end the halt: seal again

  Settings come from node.env next to this script (copy node.env.example). See README.md.
#>
param(
    [Parameter(Position = 0)][string]$Command = '',
    [Parameter(Position = 1)][string]$Arg1 = '',
    [Parameter(Position = 2)][string]$Arg2 = '',
    [switch]$Validator
)
$ErrorActionPreference = 'Stop'
$Here = $PSScriptRoot

# ---- settings (node.env uses KEY=value lines, # comments)
$cfg = @{
    ROLE = 'fullnode'; DATA_DIR = (Join-Path $Here 'data'); NAT = 'any'; P2P_PORT = '__P2P_PORT__'; DISCOVERY = '0'
    MIN_TIP_WEI = '1000000000'; HTTP_ADDR = '127.0.0.1'; HTTP_PORT = '__HTTP_PORT__'; WS_PORT = '__WS_PORT__'; CACHE_MB = '1024'
    EXTRA_PEERS = ''; TRUSTED_PEERS = ''; MAX_PEERS = '50'; HTTP_VHOSTS = '*'
}
$envFile = if ($env:OYSBIO_ENV) { $env:OYSBIO_ENV } else { Join-Path $Here 'node.env' }
if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
        if ($line -match '^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$') { $k = $Matches[1]; $cfg[$k] = $Matches[2] -replace '(^|\s+)#.*$', '' }
    }
}
if (-not [IO.Path]::IsPathRooted($cfg.DATA_DIR)) { $cfg.DATA_DIR = [IO.Path]::GetFullPath((Join-Path $Here $cfg.DATA_DIR)) }
$Data = $cfg.DATA_DIR
$Bin = Join-Path $Here 'bin\oysbio-windows-amd64.exe'
$Genesis = Join-Path $Here 'network\genesis.json'
$PeersFile = Join-Path $Here 'network\peers.txt'
# Pipe name derived from the data folder (stable across runs), so several nodes can share a machine.
$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($Data.ToLower()))).Replace('-', '').Substring(0, 8).ToLower()
$IpcName = "oysbio-node-$hash.ipc"
$Ipc = '\\.\pipe\' + $IpcName

function Say([string]$m) { Write-Host "[oysbio] $m" }
function Fail([string]$m) { throw $m }
function Run-Bin([string[]]$a) {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $out = & $Bin @a 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $prev }
    if ($LASTEXITCODE -ne 0) { Fail "oysbio $($a[0]) failed:`n$($out -join "`n")" }
    return ($out -join "`n")
}
function ChainId { ((Get-Content -Raw $Genesis | ConvertFrom-Json).config.chainId) }
function Running { [IO.Directory]::GetFiles('\\.\pipe\') -contains $Ipc }
function Js([string]$code) { Run-Bin @('attach', '--exec', $code, $Ipc) }
# A vote that already took effect stays in the node's proposal list; if the same address were later
# removed (or added) again, the node would vote again by itself. Drop such old votes.
function Clear-OldVotes {
    $done = ((Js '(function(){var s=clique.getSigners().map(function(a){return a.toLowerCase()});var p=clique.proposals;var o=[];for(var k in p){if(p[k]===(s.indexOf(k.toLowerCase())>=0)){clique.discard(k);o.push(k)}}return o.join(String.fromCharCode(44))})()') -join '').Trim().Trim('"')
    if ($done -and $done -ne 'undefined') { Say "Dropped old votes that already took effect: $done" }
}
function Address {
    $f = Get-ChildItem (Join-Path $Data 'keystore') -Filter 'UTC--*' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($f) { '0x' + (Get-Content -Raw $f.FullName | ConvertFrom-Json).address }
}
function PubKey {
    $cache = Join-Path $Data 'nodekey.pub'
    if (Test-Path $cache) { return (Get-Content -Raw $cache).Trim() }
    $out = if (Running) { Js 'admin.nodeInfo.enode' } else {
        Run-Bin @('--datadir', $Data, '--nodiscover', '--maxpeers', '0', '--port', '0', '--ipcdisable', '--authrpc.port', '0', '--verbosity', '1', 'console', '--exec', 'admin.nodeInfo.enode')
    }
    if ($out -notmatch 'enode://([0-9a-f]{128})') { Fail "Could not read this node's enode." }
    [IO.File]::WriteAllText($cache, $Matches[1]); $Matches[1]
}
function PublicIp { if ($cfg.NAT -match '^extip:(.+)$') { $Matches[1] } else { '<this-server-ip>' } }
function Protect([string]$path) {
    $me = "$env:USERDOMAIN\$env:USERNAME"
    & icacls $path /reset /T /C /Q 2>&1 | Out-Null
    # (OI)(CI) are inheritance flags for folders; on a file they left it with no access at all (found 12 Dec 2026:
    # password.txt and the seal key could not be read, so a validator on Windows could not start)
    $perm = if (Test-Path -LiteralPath $path -PathType Container) { '(OI)(CI)F' } else { 'F' }
    & icacls $path /inheritance:r /grant:r "${me}:$perm" /C /Q 2>&1 | Out-Null
}

switch ($Command) {
    'init' {
        if (-not (Test-Path $Genesis)) { Fail 'network\genesis.json is missing from this package.' }
        New-Item -ItemType Directory -Force $Data | Out-Null
        if (-not (Test-Path (Join-Path $Data 'oysbio\chaindata'))) {
            Run-Bin @('init', '--datadir', $Data, $Genesis) | Out-Null
            Say "Data folder ready      : $Data (__NAME__, chain ID $(ChainId))"
        } else { Say "Data folder exists     : $Data" }
        if ($Validator) {
            if (-not (Address)) {
                $pw = Join-Path $Data 'password.txt'
                if (-not (Test-Path $pw)) {
                    $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
                    [IO.File]::WriteAllText($pw, ([Convert]::ToBase64String($b) -replace '[+/=]', ''))
                }
                Run-Bin @('account', 'new', '--keystore', (Join-Path $Data 'keystore'), '--password', $pw) | Out-Null
                Protect (Join-Path $Data 'keystore'); Protect $pw
                Say "Validator key created. Back up $Data\keystore and $Data\password.txt offline."
            }
            # the ML-DSA-44 seal key of the hybrid validator seal (node 1.2.0 and later): made here, never replaced; only its
            # public key leaves this computer, and a node release must carry it before this validator can seal after the fork
            $pq = Join-Path $Data 'pqseal.key'
            $pqPub = Join-Path $Data 'pqseal.pub.json'
            if (-not (Test-Path $pq)) {
                $out = Run-Bin @('oysbio-pqseal', 'new', $pq)
                $json = [regex]::Match($out, '(?s)\{.*\}').Value
                if (-not $json) { Fail 'Could not create the seal key.' }
                [IO.File]::WriteAllText($pqPub, $json + "`n")
                Protect $pq
                Say "Seal key created ($pq, never shared). Back it up offline with the validator key."
            }
            Say "Seal public key        : $pqPub (send this file with the address and enode)"
            Say "Validator address      : $(Address)"
            Say 'Send this address and the enode below to the OysBio team. Existing validators vote it in.'
        }
        Say "Enode                  : enode://$(PubKey)@$(PublicIp):$($cfg.P2P_PORT)"
    }
    'start' {
        if (-not (Test-Path (Join-Path $Data 'oysbio\chaindata'))) { Fail 'Run: .\oysbio-node.ps1 init' }
        if (Running) { Fail 'A node is already running on this data folder.' }
        Run-Bin @('init', '--datadir', $Data, $Genesis) | Out-Null   # apply chain settings from genesis.json
        $peers = @()
        if (Test-Path $PeersFile) { $peers += Get-Content $PeersFile | Where-Object { $_ -match '^enode://[0-9a-f]{128}@' } }
        $peers += ($cfg.EXTRA_PEERS -split ',') | Where-Object { $_ -match '^enode://' }
        $list = ($peers | ForEach-Object { '"' + $_.Trim() + '"' } | Select-Object -Unique) -join ', '
        # trusted peers keep their slot even when the node is full (a sentry's own validator)
        $trusted = (($cfg.TRUSTED_PEERS -split ',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^enode://[0-9a-f]{128}@' } | ForEach-Object { '"' + $_ + '"' } | Select-Object -Unique) -join ', '
        [IO.File]::WriteAllText((Join-Path $Data 'config.toml'), "[Node.P2P]`nStaticNodes = [$list]`nBootstrapNodes = [$list]`nTrustedNodes = [$trusted]`n")
        $a = @('--config', (Join-Path $Data 'config.toml'), '--datadir', $Data, '--networkid', "$(ChainId)",
            '--syncmode', 'full', '--gcmode', 'archive', '--snapshot=false', '--cache', $cfg.CACHE_MB, '--port', $cfg.P2P_PORT, '--nat', $cfg.NAT, '--maxpeers', $cfg.MAX_PEERS,
            '--ipcpath', $IpcName, '--authrpc.port', '0', '--miner.gasprice', $cfg.MIN_TIP_WEI, '--txpool.pricelimit', $cfg.MIN_TIP_WEI)
        # A validator never runs peer discovery: it talks only to its listed peers, whatever DISCOVERY says.
        if ($cfg.ROLE -eq 'validator' -or $cfg.DISCOVERY -ne '1') { $a += '--nodiscover' }
        switch ($cfg.ROLE) {
            'validator' {
                $addr = Address
                if (-not $addr) { Fail 'No validator key. Run: .\oysbio-node.ps1 init -Validator' }
                $a += @('--miner.etherbase', $addr, '--unlock', $addr, '--password', (Join-Path $Data 'password.txt'))
                if (Test-Path (Join-Path $Data 'pqseal.key')) { $a += @('--oysbio.pqseal.key', (Join-Path $Data 'pqseal.key')) }
                if (Test-Path (Join-Path $Data 'HALT')) { Say "HALT active ($((Get-Content -Raw (Join-Path $Data 'HALT')).Trim())): not sealing until .\oysbio-node.ps1 resume" } else { $a += '--mine' }
                Say "VALIDATOR $addr | __NAME__, chain ID $(ChainId) (no HTTP RPC: the key is unlocked)"
            }
            'rpc' {
                $a += @('--txpool.nolocals', '--http', '--http.addr', $cfg.HTTP_ADDR, '--http.port', $cfg.HTTP_PORT,
                    '--http.api', 'eth,net,web3,txpool,clique', '--http.corsdomain', '*', '--http.vhosts', $cfg.HTTP_VHOSTS,
                    '--ws', '--ws.addr', $cfg.HTTP_ADDR, '--ws.port', $cfg.WS_PORT, '--ws.api', 'eth,net,web3', '--ws.origins', '*',
                    '--rpc.gascap', '50000000', '--rpc.txfeecap', '100', '--rpc.batch-request-limit', '1000', '--rpc.batch-response-max-size', '10000000')
                Say "RPC NODE | __NAME__, chain ID $(ChainId) | http $($cfg.HTTP_ADDR):$($cfg.HTTP_PORT)"
            }
            'fullnode' { $a += '--txpool.nolocals'; Say "FULL NODE | __NAME__, chain ID $(ChainId)" }
            default { Fail "ROLE must be fullnode, rpc or validator (got '$($cfg.ROLE)')" }
        }
        try { $Host.UI.RawUI.WindowTitle = "OysBio __NETWORK__ node ($($cfg.ROLE))" } catch { }
        & $Bin @a
    }
    'info' {
        if (-not (Running)) { Fail 'The node is not running.' }
        # No double quotes inside the JavaScript: Windows PowerShell 5.1 does not escape them for native programs.
        # A single quote inside it must be doubled, or the string ends there (releases up to 1.2.0 printed an empty info).
        $out = Js '(function () { var h = eth.blockNumber, b = eth.getBlock(h), s = clique.getSigners(), me = null; try { me = eth.coinbase; } catch (e) { me = null; } var n = s.length, w = Math.max(2 * n, 6), seen = {}; for (var i = h; i > h - w && i > 0; i--) { seen[clique.getSigner(eth.getBlock(i).hash).toLowerCase()] = 1; } var on = s.filter(function (a) { return seen[a.toLowerCase()]; }).length; var mine = !!me && s.map(function (a) { return a.toLowerCase(); }).indexOf(me.toLowerCase()) >= 0; var sf = null; try { var r = web3.currentProvider.send({jsonrpc: ''2.0'', id: 1, method: ''eth_getBlockByNumber'', params: [''safe'', false]}); if (r.result) { sf = parseInt(r.result.number, 16); } } catch (e) { sf = null; } return JSON.stringify({ block: h, age: Math.floor(Date.now() / 1000) - b.timestamp, peers: admin.peers.length, validators: n, online: on, mining: eth.mining, mine: mine, safe: sf }); })()'
        $line = ($out -split "`n" | Where-Object { $_ -match '^"' } | Select-Object -Last 1)
        $i = ($line | ConvertFrom-Json) | ConvertFrom-Json
        $state = if ($i.mining) { if ($i.mine) { 'validator, sealing blocks' } else { 'waiting for validators to vote it in' } } else { 'not a validator' }
        Write-Host ("block      : #{0} ({1} s ago)" -f $i.block, $i.age)
        if ($null -ne $i.safe) { Write-Host ("safe block : #{0} ({1} blocks behind; final once a majority of validators sealed on top)" -f $i.safe, ($i.block - $i.safe)) }
        Write-Host ("peers      : {0}" -f $i.peers)
        if (Test-Path (Join-Path $Data 'HALT')) { Write-Host "HALT       : $((Get-Content -Raw (Join-Path $Data 'HALT')).Trim())" -ForegroundColor Yellow }
        Write-Host ("validators : {0} of {1} online, {2} needed for normal block time" -f $i.online, $i.validators, ([Math]::Floor($i.validators / 2) + 1))
        Write-Host ("this node  : {0}" -f $state)
        if (Address) { Write-Host "address    : $(Address)" }
        Write-Host "enode      : enode://$(PubKey)@$(PublicIp):$($cfg.P2P_PORT)"
    }
    'vote' {
        if (-not (Running)) { Fail 'The node is not running.' }
        Clear-OldVotes
        if ($Arg2 -notmatch '^0x[0-9a-fA-F]{40}$') { Fail 'Usage: .\oysbio-node.ps1 vote add|remove 0xADDRESS' }
        $auth = switch ($Arg1) { 'add' { 'true' } 'remove' { 'false' } default { Fail 'Usage: vote add|remove 0xADDRESS' } }
        Js "clique.propose('$($Arg2.ToLower())', $auth)" | Out-Null
        Say 'Vote recorded. It passes when more than half of the validators have voted. Check: .\oysbio-node.ps1 votes'
    }
    'votes' {
        if (-not (Running)) { Fail 'The node is not running.' }
        Clear-OldVotes
        $out = Js 'JSON.stringify({validators: clique.getSigners(), votesInProgress: clique.getSnapshot().tally, myVotes: clique.proposals})'
        $line = ($out -split "`n" | Where-Object { $_ -match '^"' } | Select-Object -Last 1)
        (($line | ConvertFrom-Json) | ConvertFrom-Json) | ConvertTo-Json -Depth 6
    }
    'console' { if (-not (Running)) { Fail 'The node is not running.' }; & $Bin attach $Ipc }
    'halt' {
        if (-not (Running)) { Fail 'The node is not running.' }
        [IO.File]::WriteAllText((Join-Path $Data 'HALT'), ('{0:yyyy-MM-dd HH:mm:ss zzz} {1}' -f (Get-Date), $(if ($Arg1) { $Arg1 } else { 'no reason given' })))
        Js 'miner.stop()' | Out-Null
        Say 'Halted: this validator no longer seals, also after a restart. The node keeps syncing and serving.'
        Say 'Run the same on every validator, then follow the emergency procedure. End with: .\oysbio-node.ps1 resume'
    }
    'rollback' {
        if (-not (Running)) { Fail 'The node is not running.' }
        if (-not (Test-Path (Join-Path $Data 'HALT'))) { Fail 'Roll back only while halted: .\oysbio-node.ps1 halt "reason"' }
        if ($Arg1 -notmatch '^\d+$') { Fail 'Usage: .\oysbio-node.ps1 rollback <block number>' }
        if ($Arg2 -ne 'yes' -and (Read-Host "Rewind this node to block $Arg1? Blocks above it are discarded here. Type YES") -ne 'YES') { Say 'Cancelled.'; return }
        Js ("debug.setHead('0x{0:x}')" -f [long]$Arg1) | Out-Null
        Say "Rewound to block $Arg1. The node now follows the chain its peers have. Check: .\oysbio-node.ps1 info"
    }
    'resume' {
        if (-not (Running)) { Fail 'The node is not running.' }
        $h = Join-Path $Data 'HALT'
        if (Test-Path $h) { Move-Item $h (Join-Path $Data ('HALT.{0:yyyyMMdd-HHmmss}.done' -f (Get-Date))) -Force }
        if ($cfg.ROLE -eq 'validator') { Js 'miner.start()' | Out-Null; Say 'Halt ended: sealing again.' } else { Say 'Halt flag removed.' }
    }
    'import' {
        # A chain snapshot: every block in it is executed and checked here; a file of the other network is refused.
        if (-not $Arg1 -or -not (Test-Path $Arg1 -PathType Leaf)) { Fail 'Usage: .\oysbio-node.ps1 import <snapshot file, .rlp or .rlp.gz>' }
        if (Running) { Fail 'Stop the node first (Ctrl+C in its window), then import.' }
        if (-not (Test-Path $Genesis)) { Fail 'network\genesis.json is missing from this package.' }
        New-Item -ItemType Directory -Force $Data | Out-Null
        Run-Bin @('init', '--datadir', $Data, $Genesis) | Out-Null
        Say "Importing $Arg1 into $Data. Every block is executed and checked; this can take a while."
        & $Bin import --datadir $Data --syncmode full --gcmode archive --snapshot=false --cache $cfg.CACHE_MB (Resolve-Path $Arg1).Path
        if ($LASTEXITCODE -ne 0) { Fail 'Import failed. A snapshot of the other network, or a damaged file, is refused; check its SHA-256.' }
        Say 'Imported. Start the node: .\oysbio-node.ps1 start'
    }
    'version' { & $Bin version }
    default { Get-Help $PSCommandPath; exit 1 }
}
