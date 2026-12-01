import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXPLORER = process.env.OYSBIO_EXPLORER_URL || 'http://127.0.0.1:4000';
const NETS = [
  { key: 'testnet', path: '/testnet', rpc: 'http://127.0.0.1:9545' },
  { key: 'mainnet', path: '', rpc: 'http://127.0.0.1:8545' },
];
const OUT = path.join(ROOT, 'sdk', 'results', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { startedAt: new Date().toISOString(), checks: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 170)}]` : ''}`);
};
const num = (h) => Number.parseInt(h, 16);
async function rpc(url, method, params = []) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

for (const n of NETS) {
  const s = await (await fetch(`${EXPLORER}${n.path}/api/status`)).json();
  const head = num(await rpc(n.rpc, 'eth_blockNumber'));
  check(`${n.key}: block height = node head (within 2 blocks)`, Math.abs(s.head.number - head) <= 2, `page #${s.head.number}, node #${head}`);
  const safe = await rpc(n.rpc, 'eth_getBlockByNumber', ['safe', false]);
  check(`${n.key}: safe block = node "safe" tag (within 2 blocks)`, s.safe && Math.abs(s.safe.number - num(safe.number)) <= 2 && s.safe.source === 'node', `page #${s.safe && s.safe.number}, node #${num(safe.number)}`);
  const signers = await rpc(n.rpc, 'clique_getSigners');
  check(`${n.key}: validators = clique_getSigners`, s.validators.total === signers.length && s.validators.list.length === signers.length && s.validators.active <= signers.length, `${s.validators.active} active of ${s.validators.total}, node ${signers.length}`);
  const peers = num(await rpc(n.rpc, 'net_peerCount'));
  check(`${n.key}: peer count = net_peerCount (within 1)`, s.peers.count != null && Math.abs(s.peers.count - peers) <= 1, `page ${s.peers.count}, node ${peers}`);
  const w = s.blockTime.last100;
  if (w) {
    const [a, b] = await Promise.all([rpc(n.rpc, 'eth_getBlockByNumber', ['0x' + w.fromBlock.toString(16), false]), rpc(n.rpc, 'eth_getBlockByNumber', ['0x' + w.toBlock.toString(16), false])]);
    const exp = (num(b.timestamp) - num(a.timestamp)) / (w.toBlock - w.fromBlock);
    check(`${n.key}: average block time = node timestamps over the same blocks`, Math.abs(exp - w.avgBlockTime) < 1e-9, `${w.avgBlockTime.toFixed(3)} s over #${w.fromBlock}-#${w.toBlock}`);
    let txs = 0;
    for (let i = w.fromBlock + 1; i <= w.toBlock; i++) txs += num(await rpc(n.rpc, 'eth_getBlockTransactionCountByNumber', ['0x' + i.toString(16)]));
    check(`${n.key}: TPS = node transaction count over the same blocks / their time span`, txs === w.txs && Math.abs(w.tps - txs / w.seconds) < 1e-9, `${w.txs} transactions, ${w.tps} TPS`);
  } else check(`${n.key}: block time window present`, false, 'last100 missing');
  const r0 = s.rpc[0];
  check(`${n.key}: RPC endpoint probed: up, latency and block measured`, r0 && r0.state === 'up' && r0.latencyMs != null && r0.day.checks >= 1 && Math.abs(r0.head - head) <= 20, r0 && `${r0.url} ${r0.state} ${r0.latencyMs} ms, ${r0.day.ok}/${r0.day.checks} checks`);
  check(`${n.key}: latency to the node measured`, s.latency.nodeRpcMs >= 0 && s.latency.nodeRpcMs < 5000, `${s.latency.nodeRpcMs} ms`);
  check(`${n.key}: new-block arrival measured from live blocks`, s.latency.blockArrival && s.latency.blockArrival.blocks >= 1 && s.latency.blockArrival.medianMs >= 0, s.latency.blockArrival && `median ${s.latency.blockArrival.medianMs} ms over ${s.latency.blockArrival.blocks} blocks`);
  check(`${n.key}: reorg history from the explorer's own log`, Array.isArray(s.reorgs.recent) && typeof s.reorgs.last24h.count === 'number' && s.measuredSince > 0, `${s.reorgs.all.count} recorded since ${new Date(s.measuredSince * 1000).toISOString()}`);
  results[n.key] = { head: s.head.number, safe: s.safe && s.safe.number, validators: `${s.validators.active}/${s.validators.total}`, peers: s.peers.count, avgBlockTime: w && w.avgBlockTime, tps: w && w.tps, rpc: s.rpc.map((x) => ({ url: x.url, state: x.state, ms: x.latencyMs })) };
}

const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
if (!edge) check('headless Edge available', false);
else {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oysbio-status-'));
  const port = 9339;
  const browser = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  try {
    let ws;
    for (let i = 0; i < 50 && !ws; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const p = list.find((x) => x.type === 'page');
        if (p) ws = new WebSocket(p.webSocketDebuggerUrl);
      } catch {
        await sleep(200);
      }
    }
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0;
    const pending = new Map();
    const errors = [];
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
      else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 600));
    });
    const cdp = (method, params = {}) => new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value;
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    for (const [w, h, name] of [[1280, 900, 'status'], [390, 844, 'status-mobile']]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: w < 500 ? 2 : 1, mobile: w < 500 });
      await cdp('Page.navigate', { url: `${EXPLORER}/testnet/status` });
      for (let i = 0; i < 60 && !(await ev("!!document.querySelector('.st-tiles')")); i++) await sleep(250);
      await sleep(1500);
      const text = await ev('document.body.innerText');
      check(`page ${name}: every section rendered`, ['Block height', 'Average block time', 'Transactions per second', 'Active validators', 'Peer count', 'Network latency', 'Safe block height', 'Reorganization history', 'RPC availability'].every((x) => text.includes(x)));
      check(`page ${name}: no horizontal scroll`, await ev('document.documentElement.scrollWidth <= window.innerWidth + 1'), await ev('document.documentElement.scrollWidth + " vs " + window.innerWidth'));
      const fullH = Math.min(6000, await ev('document.documentElement.scrollHeight'));
      const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: fullH, scale: 1 } });
      fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(shot.result.data, 'base64'));
    }
    check('page: no JavaScript errors', errors.length === 0, errors.join(' | '));
    ws.close();
  } finally {
    browser.kill();
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        fs.rmSync(prof, { recursive: true, force: true });
        break;
      } catch {
      }
    }
  }
}

results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.writeFileSync(path.join(ROOT, 'sdk', 'results', 'status-e2e.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.passed} of ${results.total} checks passed`);
process.exit(failures ? 1 : 0);
