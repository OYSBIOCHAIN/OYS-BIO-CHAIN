#!/usr/bin/env node
// OysBio command-line miner. Mines OYS on all cores of a computer or server and sends each solution
// through the explorer's relayer, so the receiving address needs no gas money. The reward goes to
// --address: the address, the relayer and its fee are part of every hash.
//
//   node oysbio-miner.mjs --address 0xYourAddress [--threads 8] [--explorer https://explorer-testnet.oys.bio]
//
// Needs Node.js 20 or newer. Stop with Ctrl+C.
import os from 'node:os';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createSearch } from '../explorer/web/src/lib/mining-core.js';

const VERSION = '1.1.0';

if (!isMainThread) {
  // ---------------------------------------------------------------- mining thread
  let search = null;
  let gen = 0;
  let running = false;
  const slice = () => {
    if (!search) {
      running = false;
      return;
    }
    const mine = gen;
    const t0 = performance.now();
    let hashes = 0;
    const found = [];
    while (performance.now() - t0 < 500) {
      for (const f of search.run(2048)) found.push(f);
      hashes += 2048;
    }
    parentPort.postMessage({ type: 'progress', gen: mine, hashes, found });
    setImmediate(slice);
  };
  parentPort.on('message', (m) => {
    if (m.type === 'job') {
      search = createSearch(m.job);
      gen = m.gen;
      if (!running) {
        running = true;
        slice();
      }
    } else if (m.type === 'stop') {
      search = null;
    }
  });
  void workerData;
} else {
  // ---------------------------------------------------------------- main
  const argv = process.argv.slice(2);
  const opt = (k, d) => {
    const i = argv.indexOf(`--${k}`);
    return i < 0 ? d : argv[i + 1];
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`OysBio miner ${VERSION}

  node oysbio-miner.mjs --address 0xYourAddress [options]

  --address   address that receives the rewards (required)
  --threads   mining threads (default: number of cores minus one)
  --explorer  explorer that relays solutions (default https://explorer-testnet.oys.bio)
  --api-key   explorer API key, for a higher request limit (optional)
`);
    process.exit(0);
  }
  const address = String(opt('address', '') || '');
  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/.test(address)) {
    console.error('Give the address that receives the rewards: --address 0x...');
    process.exit(2);
  }
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const threads = Math.max(1, Math.min(256, Number(opt('threads', Math.max(1, cores - 1))) || 1));
  const explorer = String(opt('explorer', 'https://explorer-testnet.oys.bio')).replace(/\/+$/, '');
  const apiKey = opt('api-key', process.env.OYSBIO_API_KEY || '');
  const headers = { 'user-agent': `oysbio-miner/${VERSION}`, 'content-type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}) };

  async function api(p, body) {
    const r = await fetch(`${explorer}/api${p}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
    return j;
  }

  const rate = (h) => (h >= 1e9 ? (h / 1e9).toFixed(2) + ' GH/s' : h >= 1e6 ? (h / 1e6).toFixed(2) + ' MH/s' : h >= 1e3 ? (h / 1e3).toFixed(1) + ' kH/s' : Math.round(h) + ' H/s');
  const stamp = () => new Date().toISOString().slice(11, 19);
  const say = (m) => console.log(`${stamp()}  ${m}`);

  let info = null;
  let gen = 0;
  let key = '';
  let total = 0;
  let windowHashes = 0;
  let windowStart = Date.now();
  let lastRate = 0;
  const stats = { solutions: 0, earned: 0, refused: 0 };
  const workers = [];
  const seen = new Set();

  function jobFor() {
    const w = info.work;
    return {
      base: { challenge: w.challenge, beneficiary: address, feeRecipient: info.relayer.address, feeBps: info.relayer.feeBps, target: w.target },
      meta: { epoch: w.epoch, beneficiary: address, feeRecipient: info.relayer.address, feeBps: info.relayer.feeBps },
    };
  }
  let job = null;
  function sendJobs() {
    gen++;
    job = jobFor();
    for (const w of workers) w.postMessage({ type: 'job', gen, job: { ...job.base, prefix: '0x' + crypto.randomBytes(24).toString('hex') } });
  }

  // A full round refuses more solutions; the contract still accepts them during the next round, so
  // they are held and sent as soon as the next round starts instead of being thrown away.
  const held = [];
  let fullEpoch = -1;
  async function submit(f, meta) {
    if (seen.has(f.nonce)) return;
    seen.add(f.nonce);
    if (seen.size > 5000) seen.clear();
    return send(f, meta);
  }
  async function send(f, meta) {
    if (meta.epoch === fullEpoch) {
      if (held.length < 200) held.push([f, meta]);
      return;
    }
    try {
      const r = await api('/mining/submit', { ...meta, nonce: f.nonce });
      const got = Number(r.reward) * (1 - r.feeBps / 10000);
      stats.solutions++;
      stats.earned += got;
      say(`solution paid: +${got.toFixed(4)} ${info.symbol}  tx ${r.txHash}`);
    } catch (e) {
      if (/free mining limit/i.test(e.message)) {
        say(`${e.message} Stopping: run the miner again after 00:00 UTC, or get a booster on the mining page.`);
        quit();
        return;
      }
      if (/round has paid all/i.test(e.message)) {
        if (fullEpoch !== meta.epoch) say(`round ${meta.epoch} is full: holding solutions for the next round`);
        fullEpoch = meta.epoch;
        if (held.length < 200) held.push([f, meta]);
        return;
      }
      stats.refused++;
      say(`solution refused: ${e.message}`);
      if (e.status === 409) refresh().catch(() => {});
    }
  }
  function release(epoch) {
    const keep = held.splice(0).filter(([, m]) => m.epoch === epoch - 1);
    fullEpoch = -1;
    if (keep.length) say(`sending ${keep.length} held solutions`);
    for (const [f, m] of keep) send(f, m);
  }

  async function refresh() {
    const i = await api('/mining');
    if (!i.enabled) throw new Error(i.reason || 'Mining is not available on this explorer.');
    if (!i.relayer) throw new Error('This explorer has no relayer.');
    info = i;
    const k = `${i.work.epoch}|${i.work.challenge}|${i.work.target}`;
    if (k !== key) {
      const first = !key;
      key = k;
      sendJobs();
      if (!first) say(`round ${i.work.epoch}: ${(i.work.hashesPerSolution / 1e6).toFixed(2)} M hashes per solution, reward ${i.work.reward} ${i.symbol}`);
      if (held.length && i.work.epoch !== fullEpoch) release(i.work.epoch);
    }
    if (i.paused) say('mining is paused by the guardian; solutions are not paid until it resumes');
  }

  try {
    await refresh();
  } catch (e) {
    console.error(`Cannot start: ${e.message}`);
    process.exit(1);
  }
  say(`OysBio miner ${VERSION} · ${threads} threads · rewards to ${address}`);
  say(`explorer ${explorer} · relayer fee ${info.relayer.feeBps / 100}% · reward ${info.work.reward} ${info.symbol} per solution`);
  for (let t = 0; t < threads; t++) {
    const w = new Worker(new URL(import.meta.url), { workerData: { t } });
    w.on('message', (m) => {
      if (m.type !== 'progress') return;
      total += m.hashes;
      windowHashes += m.hashes;
      if (m.gen === gen && job) for (const f of m.found) submit(f, job.meta);
    });
    w.on('error', (e) => say(`thread stopped: ${e.message}`));
    workers.push(w);
  }
  sendJobs();

  setInterval(() => refresh().catch((e) => say(`explorer: ${e.message}`)), 6000);
  setInterval(() => {
    const now = Date.now();
    lastRate = (windowHashes * 1000) / Math.max(1, now - windowStart);
    windowHashes = 0;
    windowStart = now;
    const share = Math.min(1, lastRate / Math.max(info.stats.hashrate, lastRate, 1));
    const perDay = Math.min((lastRate * 86400) / info.work.hashesPerSolution, info.params.solutionsPerDay * share);
    say(`${rate(lastRate)} · ${stats.solutions} paid (${stats.earned.toFixed(4)} ${info.symbol}) · ~${perDay.toFixed(1)} solutions/day expected · network ${rate(info.stats.hashrate)} · all miners share ${Math.round(info.params.rewardPerDay)} ${info.symbol}/day`);
  }, 30000);

  const quit = () => {
    say(`stopped. ${(total / 1e6).toFixed(1)} M hashes, ${stats.solutions} solutions paid, ${stats.earned.toFixed(4)} ${info ? info.symbol : ''} earned.`);
    for (const w of workers) w.terminate();
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}
