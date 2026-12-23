#!/usr/bin/env bash
# OysBio Chain node for __NAME__ (__NETWORK__, chain ID __CHAIN_ID__): run a full node, a public RPC node,
# or a validator.
#
#   ./oysbio-node.sh init [--validator]     prepare the data folder (and a validator key)
#   ./oysbio-node.sh start                  run the node in the foreground (Ctrl+C stops it cleanly)
#   ./oysbio-node.sh import <file>          with the node stopped: import a chain snapshot (.rlp or .rlp.gz)
#   ./oysbio-node.sh info                   block, peers, validator status, address and enode
#   ./oysbio-node.sh vote add|remove 0x..   validators only: vote to add or remove a validator
#   ./oysbio-node.sh votes                  validators and votes in progress
#   ./oysbio-node.sh console                JavaScript console on the running node
#   ./oysbio-node.sh halt "reason"          validators, emergency: stop sealing, also after a restart
#   ./oysbio-node.sh rollback <block> [--yes]  emergency, while halted: rewind this node to <block>
#   ./oysbio-node.sh resume                 end the halt: seal again
#
# Settings come from node.env next to this script (copy node.env.example), or from the file
# named by OYSBIO_ENV. See README.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${OYSBIO_ENV:-$HERE/node.env}"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && { set -a; . "$ENV_FILE"; set +a; }

ROLE="${ROLE:-fullnode}"                       # fullnode | rpc | validator
DATA_DIR="${DATA_DIR:-$HERE/data}"
NAT="${NAT:-any}"
P2P_PORT="${P2P_PORT:-__P2P_PORT__}"
DISCOVERY="${DISCOVERY:-0}"
MIN_TIP_WEI="${MIN_TIP_WEI:-1000000000}"
HTTP_ADDR="${HTTP_ADDR:-127.0.0.1}"
HTTP_PORT="${HTTP_PORT:-__HTTP_PORT__}"
WS_PORT="${WS_PORT:-__WS_PORT__}"
CACHE_MB="${CACHE_MB:-1024}"
MAX_PEERS="${MAX_PEERS:-50}"
GENESIS="$HERE/network/genesis.json"
PEERS_FILE="$HERE/network/peers.txt"

die() { echo "ERROR: $*" >&2; exit 1; }
info() { echo "[oysbio] $*"; }

pick_bin() {
  local arch os
  os="$(uname -s | tr 'A-Z' 'a-z')"
  case "$(uname -m)" in x86_64|amd64) arch=amd64 ;; aarch64|arm64) arch=arm64 ;; *) die "Unsupported CPU: $(uname -m)" ;; esac
  BIN="${OYSBIO_BIN:-$HERE/bin/oysbio-$os-$arch}"
  [ -x "$BIN" ] || chmod +x "$BIN" 2>/dev/null || true
  [ -x "$BIN" ] || die "No binary for $os/$arch at $BIN"
}
pick_bin

chain_id() { grep -o '"chainId": *[0-9]*' "$GENESIS" | head -1 | grep -o '[0-9]*$'; }
ipc() { echo "$DATA_DIR/oysbio.ipc"; }
running() { [ -S "$(ipc)" ] && "$BIN" attach --exec 'eth.blockNumber' "$(ipc)" >/dev/null 2>&1; }
js() { "$BIN" attach --exec "$1" "$(ipc)" 2>/dev/null; }
address() {
  local f
  f="$(ls "$DATA_DIR"/keystore/UTC--* 2>/dev/null | head -1 || true)"
  [ -n "$f" ] && echo "0x${f##*--}"
}
pubkey() {
  if [ -f "$DATA_DIR/nodekey.pub" ]; then cat "$DATA_DIR/nodekey.pub"; return; fi
  local out
  if running; then out="$(js admin.nodeInfo.enode)"
  else out="$("$BIN" --datadir "$DATA_DIR" --nodiscover --maxpeers 0 --port 0 --ipcdisable --authrpc.port 0 --verbosity 1 console --exec admin.nodeInfo.enode 2>/dev/null)"; fi
  out="$(echo "$out" | { grep -o 'enode://[0-9a-f]\{128\}' || true; } | head -1 | cut -c9-)"
  [ -n "$out" ] || die "Could not read this node's enode."
  echo "$out" > "$DATA_DIR/nodekey.pub"
  echo "$out"
}
public_ip() { case "$NAT" in extip:*) echo "${NAT#extip:}" ;; *) echo "<this-server-ip>" ;; esac; }
peers_csv() {
  { [ -f "$PEERS_FILE" ] && grep -E '^enode://[0-9a-f]{128}@' "$PEERS_FILE" || true; echo "${EXTRA_PEERS:-}" | tr ',' '\n'; } \
    | tr -d ' \t\r' | { grep -E '^enode://' || true; } | sort -u | paste -sd, -
}
trusted_csv() { echo "${TRUSTED_PEERS:-}" | tr ',' '\n' | tr -d ' \t\r' | { grep -E '^enode://[0-9a-f]{128}@' || true; } | sort -u | paste -sd, -; }
toml_list() { echo "$1" | tr ',' '\n' | sed '/^$/d;s/.*/"&"/' | paste -sd, -; }

cmd_init() {
  [ -f "$GENESIS" ] || die "network/genesis.json is missing from this package."
  umask 077
  mkdir -p "$DATA_DIR"
  if [ ! -d "$DATA_DIR/oysbio/chaindata" ]; then
    "$BIN" init --datadir "$DATA_DIR" "$GENESIS" >/dev/null 2>&1 || die "init failed"
    info "Data folder ready      : $DATA_DIR (__NAME__, chain ID $(chain_id))"
  else
    info "Data folder exists     : $DATA_DIR"
  fi
  if [ "${1:-}" = "--validator" ]; then
    if [ -z "$(address)" ]; then
      [ -f "$DATA_DIR/password.txt" ] || head -c 32 /dev/urandom | base64 | tr -d '+/=\n' | head -c 40 > "$DATA_DIR/password.txt"
      chmod 600 "$DATA_DIR/password.txt"
      "$BIN" account new --keystore "$DATA_DIR/keystore" --password "$DATA_DIR/password.txt" >/dev/null 2>&1 || die "Could not create the validator key."
      chmod 700 "$DATA_DIR/keystore"
      info "Validator key created. Back up $DATA_DIR/keystore and $DATA_DIR/password.txt offline."
    fi
    # the ML-DSA-44 seal key of the hybrid validator seal (node 1.2.0 and later): made here, never replaced; only its
    # public key leaves this server, and a node release must carry it before this validator can seal after the fork
    if [ ! -f "$DATA_DIR/pqseal.key" ]; then
      "$BIN" oysbio-pqseal new "$DATA_DIR/pqseal.key" > "$DATA_DIR/pqseal.pub.json" 2>/dev/null || die "Could not create the seal key."
      chmod 600 "$DATA_DIR/pqseal.key"
      info "Seal key created ($DATA_DIR/pqseal.key, never shared). Back it up offline with the validator key."
    fi
    info "Seal public key        : $DATA_DIR/pqseal.pub.json (send this file with the address and enode)"
    info "Validator address      : $(address)"
    if grep -qi "$(address | cut -c3-)" "$GENESIS"; then
      info "This address is a validator from the genesis block."
    else
      info "Send this address and the enode below to the OysBio team. Existing validators vote it in."
    fi
  fi
  info "Enode                  : enode://$(pubkey)@$(public_ip):$P2P_PORT"
}

cmd_start() {
  [ -d "$DATA_DIR/oysbio/chaindata" ] || die "Run: $0 init$([ "$ROLE" = validator ] && echo ' --validator')"
  running && die "A node is already running on $DATA_DIR."
  # Apply chain settings from genesis.json (e.g. after a network upgrade); a different genesis is refused.
  "$BIN" init --datadir "$DATA_DIR" "$GENESIS" >/dev/null 2>&1 || die "network/genesis.json does not match the data in $DATA_DIR"
  local peers list trusted
  peers="$(peers_csv)"
  [ -n "$peers" ] || echo "WARNING: no peers in network/peers.txt or EXTRA_PEERS; this node cannot sync." >&2
  list="$(toml_list "$peers")"
  trusted="$(toml_list "$(trusted_csv)")"
  # static peers are redialled by the node; trusted peers keep their slot even when the node is full (sentries)
  printf '[Node.P2P]\nStaticNodes = [%s]\nBootstrapNodes = [%s]\nTrustedNodes = [%s]\n' "$list" "$list" "$trusted" > "$DATA_DIR/config.toml"

  local args=(--config "$DATA_DIR/config.toml" --datadir "$DATA_DIR" --networkid "$(chain_id)"
    --syncmode full --gcmode archive --snapshot=false --cache "$CACHE_MB" --port "$P2P_PORT" --nat "$NAT" --maxpeers "$MAX_PEERS"
    --ipcpath oysbio.ipc --authrpc.addr 127.0.0.1 --authrpc.port 0 --miner.gasprice "$MIN_TIP_WEI" --txpool.pricelimit "$MIN_TIP_WEI")
  # A validator never runs peer discovery: it talks only to its listed peers, whatever DISCOVERY says.
  if [ "$ROLE" = validator ] || [ "$DISCOVERY" != 1 ]; then args+=(--nodiscover); fi
  case "$ROLE" in
    validator)
      local a; a="$(address)"
      [ -n "$a" ] || die "No validator key. Run: $0 init --validator"
      args+=(--miner.etherbase "$a" --unlock "$a" --password "$DATA_DIR/password.txt")
      [ -f "$DATA_DIR/pqseal.key" ] && args+=(--oysbio.pqseal.key "$DATA_DIR/pqseal.key")
      if [ -f "$DATA_DIR/HALT" ]; then info "HALT active ($(cat "$DATA_DIR/HALT")): not sealing until $0 resume"; else args+=(--mine); fi
      info "VALIDATOR $a | __NAME__, chain ID $(chain_id) | p2p $P2P_PORT (no HTTP RPC: the key is unlocked)"
      grep -qi "${a#0x}" "$GENESIS" || info "Until the validators vote this address in, the log shows 'unauthorized signer'. That is expected." ;;
    rpc)
      args+=(--txpool.nolocals --http --http.addr "$HTTP_ADDR" --http.port "$HTTP_PORT"
        --http.api eth,net,web3,txpool,clique --http.corsdomain '*' --http.vhosts "${HTTP_VHOSTS:-*}"
        --ws --ws.addr "$HTTP_ADDR" --ws.port "$WS_PORT" --ws.api eth,net,web3 --ws.origins '*'
        --rpc.gascap 50000000 --rpc.txfeecap 100 --rpc.batch-request-limit 1000 --rpc.batch-response-max-size 10000000)
      info "RPC NODE | __NAME__, chain ID $(chain_id) | http $HTTP_ADDR:$HTTP_PORT | ws $HTTP_ADDR:$WS_PORT" ;;
    fullnode)
      args+=(--txpool.nolocals)
      info "FULL NODE | __NAME__, chain ID $(chain_id) | p2p $P2P_PORT" ;;
    *) die "ROLE must be fullnode, rpc or validator (got '$ROLE')" ;;
  esac
  exec "$BIN" "${args[@]}" "$@"
}

# A chain snapshot (admin.exportChain, see the docs): every block in it is executed and checked here, exactly as a
# sync from peers would. A file of another network is refused (its blocks do not follow this genesis).
cmd_import() {
  local f="${1:-}"
  [ -n "$f" ] && [ -f "$f" ] || die "Usage: $0 import <snapshot file, .rlp or .rlp.gz>"
  running && die "Stop the node first (Ctrl+C, or systemctl stop), then import."
  [ -f "$GENESIS" ] || die "network/genesis.json is missing from this package."
  mkdir -p "$DATA_DIR"
  "$BIN" init --datadir "$DATA_DIR" "$GENESIS" >/dev/null 2>&1 || die "network/genesis.json does not match the data in $DATA_DIR"
  info "Importing $f into $DATA_DIR. Every block is executed and checked; this can take a while."
  "$BIN" import --datadir "$DATA_DIR" --syncmode full --gcmode archive --snapshot=false --cache "$CACHE_MB" "$f" \
    || die "Import failed. A snapshot of the other network, or a damaged file, is refused; check its SHA-256."
  info "Imported. Start the node: $0 start"
}

cmd_info() {
  running || die "The node is not running."
  js '(function () {
    var h = eth.blockNumber, b = eth.getBlock(h), s = clique.getSigners(), me = null;
    try { me = eth.coinbase; } catch (e) { me = null; }
    var n = s.length, w = Math.max(2 * n, 6), seen = {};
    for (var i = h; i > h - w && i > 0; i--) { seen[clique.getSigner(eth.getBlock(i).hash).toLowerCase()] = 1; }
    var on = s.filter(function (a) { return seen[a.toLowerCase()]; }).length, need = Math.floor(n / 2) + 1;
    var mine = me && s.map(function (a) { return a.toLowerCase(); }).indexOf(me.toLowerCase()) >= 0;
    var sf = null; try { var r = web3.currentProvider.send({jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["safe", false]}); if (r.result) sf = parseInt(r.result.number, 16); } catch (e) { sf = null; }
    return "block      : #" + h + " (" + (Math.floor(Date.now() / 1000) - b.timestamp) + " s ago)" +
      (sf === null ? "" : "\nsafe block : #" + sf + " (" + (h - sf) + " blocks behind; final once a majority of validators sealed on top)") +
      "\npeers      : " + admin.peers.length +
      "\nvalidators : " + on + " of " + n + " online, " + need + " needed for normal block time" +
      "\nthis node  : " + (eth.mining ? (mine ? "validator, sealing blocks" : "waiting for validators to vote it in") : "not a validator");
  })()' | sed -e 's/^"//' -e 's/"$//' -e 's/\\n/\n/g'
  [ -n "$(address)" ] && echo "address    : $(address)"
  [ -f "$DATA_DIR/HALT" ] && echo "HALT       : $(cat "$DATA_DIR/HALT")"
  echo "enode      : enode://$(pubkey)@$(public_ip):$P2P_PORT"
}

cmd_halt() {
  running || die "The node is not running."
  echo "$(date '+%F %T %z') ${1:-no reason given}" > "$DATA_DIR/HALT"
  js 'miner.stop()' >/dev/null
  info "Halted: this validator no longer seals, also after a restart. The node keeps syncing and serving."
  info "Run the same on every validator, then follow the emergency procedure. End with: $0 resume"
}

cmd_rollback() {
  running || die "The node is not running."
  [ -f "$DATA_DIR/HALT" ] || die "Roll back only while halted: $0 halt 'reason'"
  [[ "${1:-}" =~ ^[0-9]+$ ]] || die "Usage: $0 rollback <block number> [--yes]"
  if [ "${2:-}" != --yes ]; then
    read -r -p "Rewind this node to block $1? Blocks above it are discarded here. Type YES: " ans
    [ "$ans" = YES ] || { info "Cancelled."; return; }
  fi
  js "debug.setHead('0x$(printf '%x' "$1")')" >/dev/null
  info "Rewound to block $1. The node now follows the chain its peers have. Check: $0 info"
}

cmd_resume() {
  running || die "The node is not running."
  [ -f "$DATA_DIR/HALT" ] && mv "$DATA_DIR/HALT" "$DATA_DIR/HALT.$(date +%Y%m%d-%H%M%S).done"
  if [ "$ROLE" = validator ]; then js 'miner.start()' >/dev/null; info "Halt ended: sealing again."; else info "Halt flag removed."; fi
}

# A vote that already took effect stays in the node's proposal list; if the same address were later
# removed (or added) again, the node would vote again by itself. Drop such old votes.
clear_old_votes() {
  local done
  done="$(js '(function(){var s=clique.getSigners().map(function(a){return a.toLowerCase()});var p=clique.proposals;var o=[];for(var k in p){if(p[k]===(s.indexOf(k.toLowerCase())>=0)){clique.discard(k);o.push(k)}}return o.join(String.fromCharCode(44))})()' | tr -d '"')"
  [ -n "$done" ] && [ "$done" != undefined ] && info "Dropped old votes that already took effect: $done" || true
}

cmd_vote() {
  local action="${1:-}" addr
  addr="$(echo "${2:-}" | tr 'A-F' 'a-f')"
  [[ "$addr" =~ ^0x[0-9a-f]{40}$ ]] || die "Usage: $0 vote add|remove 0xADDRESS"
  running || die "The node is not running."
  clear_old_votes
  local me signers; me="$(address | tr 'A-F' 'a-f')"
  signers="$(js 'clique.getSigners().join(",").toLowerCase()' | tr -d '"')"
  [[ ",$signers," == *",$me,"* ]] || die "This node ($me) is not a validator; its vote would not count."
  case "$action" in
    add) js "clique.propose('$addr', true)" >/dev/null ;;
    remove) js "clique.propose('$addr', false)" >/dev/null ;;
    discard) js "clique.discard('$addr')" >/dev/null; info "Vote withdrawn."; return ;;
    *) die "Usage: $0 vote add|remove|discard 0xADDRESS" ;;
  esac
  local count; count="$(echo "$signers" | tr ',' '\n' | grep -c .)"
  info "Vote recorded. It passes when more than half of the $count validators ($(( count / 2 + 1 ))) have voted."
  info "It is cast in the next block this node seals. Check progress with: $0 votes"
}

cmd_votes() {
  running || die "The node is not running."
  clear_old_votes
  js 'JSON.stringify({validators: clique.getSigners(), votesInProgress: clique.getSnapshot().tally, myVotes: clique.proposals}, null, 2)' \
    | sed -e 's/^"//' -e 's/"$//' -e 's/\\n/\n/g' -e 's/\\"/"/g'
}

case "${1:-}" in
  init) shift; cmd_init "$@" ;;
  start) shift; cmd_start "$@" ;;
  import) shift; cmd_import "$@" ;;
  info) cmd_info ;;
  vote) shift; cmd_vote "$@" ;;
  votes) cmd_votes ;;
  console) running || die "The node is not running."; exec "$BIN" attach "$(ipc)" ;;
  version) "$BIN" version ;;
  halt) shift; cmd_halt "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  resume) cmd_resume ;;
  *) sed -n '2,16p' "$0"; exit 1 ;;
esac
