import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { getAddress, parseEther, parseEventLogs, formatEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { args, network, loadAccount, wallet, readRegistry, ROOT } from '../scripts/net.mjs';
import {
  SAFE_ABI, FACTORY_ABI, createSafeCall, safeTxTypedData, templates, normalizeTx, packSignatures, execCall,
} from '../../explorer/web/src/lib/multisig-core.js';

const a = args();
const EXPLORER = String(a.get('explorer', 'http://127.0.0.1:4000'));
const API = `${EXPLORER}/testnet/api`;
const OUT = path.join(ROOT, 'contracts', 'results', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const net = network('testnet');
const reg = readRegistry(net).contracts;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { startedAt: new Date().toISOString(), checks: [], screenshots: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 180)}]` : ''}`);
};
const origin = new URL(EXPLORER).origin;
async function apiGet(p) {
  const r = await fetch(API + p);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function apiPost(p, body) {
  const r = await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

const deployer = wallet(net, loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer')));
const owners = [0, 1, 2].map(() => privateKeyToAccount(generatePrivateKey()));
const outsider = privateKeyToAccount(generatePrivateKey());
const W = owners.map((o) => wallet(net, o));
for (const acc of [...owners, outsider]) {
  await net.pub.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ to: acc.address, value: parseEther('5') }) });
}
console.log(`owners ${owners.map((o) => o.address).join(', ')}`);
const typed = (safe, tx) => safeTxTypedData({ chainId: net.info.chainId, safe, tx });
const sign = (acc, safe, tx) => acc.signTypedData(typed(safe, tx));
const plain = (t) => ({ to: t.to, value: t.value.toString(), data: t.data, operation: 0, nonce: t.nonce.toString() });

console.log('A. API');
const create = createSafeCall({ factory: reg.SafeProxyFactory.address, singleton: reg.SafeL2.address, fallbackHandler: reg.CompatibilityFallbackHandler.address, owners: owners.map((o) => o.address), threshold: 2, saltNonce: BigInt(Date.now()) });
const cr = await net.pub.waitForTransactionReceipt({ hash: await W[0].sendTransaction({ to: create.to, data: create.data }) });
const safe = getAddress(parseEventLogs({ abi: FACTORY_ABI, logs: cr.logs, eventName: 'ProxyCreation' })[0].args.proxy);
await net.pub.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ to: safe, value: parseEther('10') }) });
let s = (await apiGet(`/multisig/safe/${safe}`)).body;
check('API: Safe state from the chain (2 of 3, nonce 0, 10 tOYS)', s.isSafe && s.threshold === 2 && s.owners.length === 3 && s.nonce === 0 && s.balance === parseEther('10').toString(), JSON.stringify({ t: s.threshold, n: s.nonce }));
const mine = (await apiGet(`/multisig/safes?owner=${owners[1].address}`)).body;
check('API: "Safes of this owner" finds it (factory events)', mine.safes.some((x) => x.address === safe.toLowerCase()));
const notSafe = (await apiGet(`/multisig/safe/${reg.SafeProxyFactory.address}`)).body;
check('API: another contract is not reported as a Safe', notSafe.isSafe === false, notSafe.reason);

const R = privateKeyToAccount(generatePrivateKey()).address;
const tx0 = normalizeTx({ ...templates.sendNative({ to: R, amount: '1' }), nonce: 0n });
let r = await apiPost('/multisig/propose', { safe, tx: plain(tx0), signature: await sign(outsider, safe, tx0) });
check('API: proposal signed by a non-owner -> 403', r.status === 403, r.body.error);
const tampered = { ...plain(tx0), value: parseEther('9').toString() };
r = await apiPost('/multisig/propose', { safe, tx: tampered, signature: await sign(owners[0], safe, tx0) });
check('API: signature does not match the transaction (amount changed) -> refused', r.status === 403, r.body.error);
r = await apiPost('/multisig/propose', { safe, tx: { ...plain(tx0), operation: 1 }, signature: await sign(owners[0], safe, tx0) });
check('API: delegatecall -> 400', r.status === 400 && /delegatecall/.test(r.body.error), r.body.error);
r = await apiPost('/multisig/propose', { safe: reg.SafeL2.address, tx: plain(tx0), signature: await sign(owners[0], safe, tx0) });
check('API: proposal for an address that is not a Safe -> 400', r.status === 400, r.body.error);
r = await apiPost('/multisig/propose', { safe, tx: plain(tx0), signature: await sign(owners[0], safe, tx0), note: 'Test payment' });
check('API: owner 1 proposes and signs', r.status === 200 && r.body.signer === owners[0].address.toLowerCase(), JSON.stringify(r.body));
const h0 = r.body.safeTxHash;
r = await apiPost('/multisig/sign', { safeTxHash: h0, signature: await sign(outsider, safe, tx0) });
check('API: outsider signature on an existing proposal -> 403', r.status === 403);
r = await apiPost('/multisig/sign', { safeTxHash: h0, signature: await sign(owners[1], safe, tx0) });
s = (await apiGet(`/multisig/safe/${safe}`)).body;
check('API: owner 2 signs -> 2 of 2, status ready', r.status === 200 && s.queue[0].confirmations === 2 && s.queue[0].status === 'ready');
const pk = packSignatures(s.queue[0].signatures, { threshold: 2 });
const ex = execCall({ safe, tx: tx0, signatures: pk.signatures });
const er = await net.pub.waitForTransactionReceipt({ hash: await W[2].sendTransaction(ex) });
check('owner 3 executes with the two stored signatures', er.status === 'success' && parseEventLogs({ abi: SAFE_ABI, logs: er.logs, eventName: 'ExecutionSuccess' }).length === 1 && (await net.pub.getBalance({ address: R })) === parseEther('1'));
s = (await apiGet(`/multisig/safe/${safe}`)).body;
check('API: queue empty, history shows the execution with nonce 0', s.queue.length === 0 && s.history[0] && s.history[0].success && s.history[0].nonce === 0 && s.history[0].txHash === er.transactionHash);
r = await apiPost('/multisig/propose', { safe, tx: plain(tx0), signature: await sign(owners[0], safe, tx0) });
check('API: used nonce -> 409', r.status === 409, r.body.error);
const tx1 = normalizeTx({ ...templates.sendNative({ to: R, amount: '3' }), nonce: 1n });
await apiPost('/multisig/propose', { safe, tx: plain(tx1), signature: await sign(owners[0], safe, tx1) });
const rej = normalizeTx({ to: safe, value: 0n, data: '0x', nonce: 1n });
const rj = await apiPost('/multisig/propose', { safe, tx: plain(rej), signature: await sign(owners[1], safe, rej) });
await apiPost('/multisig/sign', { safeTxHash: rj.body.safeTxHash, signature: await sign(owners[2], safe, rej) });
s = (await apiGet(`/multisig/safe/${safe}`)).body;
const rejP = s.queue.find((p) => p.safeTxHash === rj.body.safeTxHash);
const rr = await net.pub.waitForTransactionReceipt({ hash: await W[1].sendTransaction(execCall({ safe, tx: rej, signatures: packSignatures(rejP.signatures, { threshold: 2 }).signatures })) });
s = (await apiGet(`/multisig/safe/${safe}`)).body;
check('rejection executed: the competing proposal with the same nonce is marked replaced, R got nothing more', rr.status === 'success' && s.replaced.some((p) => p.nonce === 1) && s.queue.length === 0 && (await net.pub.getBalance({ address: R })) === parseEther('1'));

console.log('B. page');
let active = 0;
const accounts = [...owners];
const requests = [];
const toBig = (types, primary, msg) => {
  const out = {};
  for (const f of types[primary]) out[f.name] = /^u?int/.test(f.type) ? BigInt(msg[f.name]) : msg[f.name];
  return out;
};
const helper = http.createServer(async (req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'content-type': 'application/json' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  let body = '';
  for await (const c of req) body += c;
  const { id, method, params = [] } = JSON.parse(body);
  requests.push(method);
  const reply = (result, error) => res.writeHead(200, cors).end(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }));
  const acc = accounts[active];
  try {
    if (method === 'oys_switch') {
      active = Number(params[0]);
      return reply([accounts[active].address.toLowerCase()]);
    }
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return reply([acc.address.toLowerCase()]);
    if (method === 'eth_chainId') return reply('0x' + net.info.chainId.toString(16));
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return reply(null);
    if (method === 'eth_signTypedData_v4') {
      if (params[0].toLowerCase() !== acc.address.toLowerCase()) throw new Error('signer mismatch');
      const td = JSON.parse(params[1]);
      const { EIP712Domain, ...types } = td.types;
      return reply(await acc.signTypedData({ domain: { chainId: Number(td.domain.chainId), verifyingContract: td.domain.verifyingContract }, types, primaryType: td.primaryType, message: toBig(types, td.primaryType, td.message) }));
    }
    if (method === 'eth_sendTransaction') {
      const t = params[0];
      return reply(await wallet(net, acc).sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n, gas: t.gas ? BigInt(t.gas) : undefined }));
    }
    const f = await fetch(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    res.writeHead(200, cors).end(await f.text());
  } catch (e) {
    reply(null, { code: -32000, message: e.shortMessage || e.message });
  }
});
await new Promise((r2) => helper.listen(32791, '127.0.0.1', r2));
const PROVIDER = `(() => {
  const listeners = {};
  const call = async (method, params) => {
    const r = await fetch('http://127.0.0.1:32791', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] }) });
    const j = await r.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
    return j.result;
  };
  window.ethereum = {
    isOysTestWallet: true,
    on(e, f) { (listeners[e] = listeners[e] || []).push(f); },
    removeListener() {},
    request: ({ method, params }) => call(method, params),
  };
  window.__oysSwitch = async (i) => { const a = await call('oys_switch', [i]); (listeners.accountsChanged || []).forEach((f) => f(a)); return a[0]; };
})();`;

const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const port = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mg-e2e-'));
const browser = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 80 && !target; i++) {
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  } catch {}
  if (!target) await sleep(250);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r2) => (ws.onopen = r2));
let msgId = 0;
const pend = new Map();
const pageErrors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m);
    pend.delete(m.id);
  }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
const cdp = (method, params = {}) => new Promise((r2) => {
  const i = ++msgId;
  pend.set(i, r2);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const x = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (x.result && x.result.exceptionDetails) throw new Error(x.result.exceptionDetails.exception?.description || 'evaluate failed');
  return x.result?.result?.value;
};
async function shot(name, { width = 1440, height = 1000, full = true } = {}) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
  await sleep(700);
  const params = { format: 'png' };
  if (full) {
    await ev('window.scrollTo(0, 0)');
    await sleep(300);
    const h = await ev('document.documentElement.scrollHeight');
    params.clip = { x: 0, y: 0, width, height: Math.min(h, 7000), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const x = await cdp('Page.captureScreenshot', params);
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(x.result.data, 'base64'));
  results.screenshots.push(path.relative(ROOT, file));
  const hs = await ev('document.documentElement.scrollWidth - innerWidth');
  check(`screenshot ${name}: no horizontal scroll`, hs <= 0, hs);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
}
async function waitFor(expr, ms = 60000, label = expr) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ev(expr).catch(() => false)) return true;
    await sleep(400);
  }
  throw new Error(`timeout waiting for ${label}`);
}
const clickText = (t, sel = 'button') =>
  ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.trim().includes(${JSON.stringify(t)}) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
const setValue = (sel, value) =>
  ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const text = () => ev('document.body.innerText');

await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Page.setBypassCSP', { enabled: true });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: PROVIDER });
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

let uiSafe = null;
try {
  await cdp('Page.navigate', { url: `${EXPLORER}/multisig` });
  await waitFor(`!!document.querySelector('.mg-grid')`, 20000, 'mainnet page');
  check('Mainnet: Multisig page available (contracts registered)', /Create a Safe/.test(await text()));

  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/multisig` });
  await waitFor(`!!document.querySelector('.mg-grid')`, 20000, 'testnet page');
  await clickText('Connect wallet');
  await waitFor(`document.body.innerText.includes('Your Safes')`, 20000, 'my safes');
  check('owner 1 connected: "Your Safes" lists the Safe from part A', (await text()).toLowerCase().includes(safe.toLowerCase()));
  await setValue('textarea', owners.map((o) => o.address).join('\n'));
  await sleep(300);
  await setValue('.mg-create select', '2');
  await sleep(500);
  const t1 = await text();
  check('create form: predicted address shown, threshold 2 of 3', /will be created at\s+0x[0-9a-fA-F]{40}/.test(t1) && /2 of 3/.test(t1));
  const predicted = (t1.match(/will be created at\s+(0x[0-9a-fA-F]{40})/) || [])[1];
  await shot('mg-1-create');
  await clickText('Create Safe');
  await waitFor(`location.pathname.includes('/multisig/0x') && document.body.innerText.includes('Owners')`, 120000, 'safe page');
  uiSafe = (await ev('location.pathname')).split('/').pop();
  check('Safe created from the page at the predicted address', predicted && uiSafe.toLowerCase() === predicted.toLowerCase(), `${uiSafe} vs ${predicted}`);
  await net.pub.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ to: uiSafe, value: parseEther('4') }) });
  await cdp('Page.reload');
  await waitFor(`document.body.innerText.includes('4 tOYS')`, 30000, 'balance');
  check('Safe page: balance, 2 of 3, three owners with "you"', /2 of 3/.test(await text()) && (await ev(`document.querySelectorAll('.mg-owners li').length`)) === 3 && /you/.test(await text()));

  const R2 = privateKeyToAccount(generatePrivateKey()).address;
  await setValue('.mg-main input[placeholder="0x…"]', R2);
  await setValue('.mg-amt input', '1.5');
  await setValue('.mg-note input', 'UI test payment');
  await sleep(400);
  check('preview describes the transaction', (await text()).includes(`Send 1.5 tOYS to ${R2}`));
  await shot('mg-2-new-transaction');
  await clickText('Sign and propose');
  await waitFor(`document.querySelectorAll('.mg-queue li').length === 1`, 30000, 'queue');
  check('queue: 1 of 2 signed by owner 1', /1\s*of 2 signed/.test(await text()));
  check('owner 1 cannot execute alone with 1 of 2 (button absent)', !(await ev(`[...document.querySelectorAll('.mg-queue button')].some((b) => b.textContent.includes('Execute'))`)));

  await ev('window.__oysSwitch(1)');
  await cdp('Page.reload');
  await waitFor(`document.querySelectorAll('.mg-queue li').length === 1`, 30000, 'queue for owner 2');
  await clickText('Connect wallet');
  await sleep(800);
  await shot('mg-3-owner2-queue');
  await clickText('Sign', '.mg-queue button');
  await waitFor(`/2\\s*of 2 signed/.test(document.body.innerText)`, 30000, '2 of 2');
  check('owner 2 signs: 2 of 2', true);
  await clickText('Execute', '.mg-queue button');
  await waitFor(`document.body.innerText.includes('Executed') && document.querySelectorAll('.mg-queue li').length === 0`, 120000, 'executed');
  check('executed from the page: R2 received 1.5 tOYS', (await net.pub.getBalance({ address: R2 })) === parseEther('1.5'));
  await shot('mg-4-history');
  await shot('mg-5-mobile', { width: 390, height: 844 });
  check('no JavaScript errors on the page', pageErrors.length === 0, pageErrors.join(' | '));
} catch (e) {
  check(`UI flow: ${e.message}`, false);
  await shot('mg-error', { full: false }).catch(() => {});
} finally {
  ws.close();
  browser.kill();
  helper.close();
}
results.finishedAt = new Date().toISOString();
results.safe = safe;
results.uiSafe = uiSafe;
results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'multisig-e2e.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.passed} of ${results.total} checks passed`);
process.exit(failures ? 1 : 0);
