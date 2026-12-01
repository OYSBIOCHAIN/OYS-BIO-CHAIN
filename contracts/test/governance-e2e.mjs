import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { getAddress, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, ROOT } from '../scripts/net.mjs';

const a = args();
const EXPLORER = String(a.get('explorer', 'http://127.0.0.1:4000'));
const API = `${EXPLORER}/testnet/api`;
const OUT = path.join(ROOT, 'contracts', 'results', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const net = network('testnet');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { startedAt: new Date().toISOString(), checks: [], screenshots: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 200)}]` : ''}`);
};
const gov = async () => (await fetch(`${API}/governance`)).json();
async function govUntil(cond) {
  let g;
  for (let i = 0; i < 40; i++) {
    g = await gov();
    if (cond(g)) return g;
    await sleep(500);
  }
  return g;
}

const DEMO = path.join(ROOT, 'keys', 'testnet', 'multisig-demo');
const owners = [1, 2, 3].map((i) => loadAccount(path.join(DEMO, `owner${i}`)));
const reg0 = readRegistry(net);
const G = reg0.governance;
if (!G || !G.timelocks) throw new Error('Run scripts/deploy-governance.mjs first.');
const govSafe = G.governanceSafe.address;
const guardian = G.guardian.address;
const timelock = G.timelocks[0].address;
const deployer = wallet(net, loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer')));
for (const o of owners) {
  if ((await net.pub.getBalance({ address: o.address })) < parseEther('1')) await net.pub.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ to: o.address, value: parseEther('2') }) });
}

const MS2 = artifact('OysBioMultiSenderV2');
const drillR = await net.pub.waitForTransactionReceipt({ hash: await deployer.deployContract({ abi: MS2.abi, bytecode: MS2.bytecode, args: [getAddress(timelock), getAddress(guardian)] }) });
const drill = drillR.contractAddress.toLowerCase();
{
  const reg = readRegistry(net);
  reg.governance.pausable.push({ address: drill, name: 'Multi-Send V2 (e2e pause drill)', admin: timelock, guardian, block: Number(drillR.blockNumber), drill: true });
  writeRegistry(net, reg);
}
console.log(`drill contract ${drill}`);

let active = 0;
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
  const reply = (result, error) => res.writeHead(200, cors).end(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }));
  const acc = owners[active];
  try {
    if (method === 'oys_switch') {
      active = Number(params[0]);
      return reply([owners[active].address.toLowerCase()]);
    }
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return reply([acc.address.toLowerCase()]);
    if (method === 'eth_chainId') return reply('0x' + net.info.chainId.toString(16));
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return reply(null);
    if (method === 'eth_signTypedData_v4') {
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
await new Promise((r) => helper.listen(32791, '127.0.0.1', r));
const PROVIDER = `(() => {
  const listeners = {};
  const call = async (method, params) => {
    const r = await fetch('http://127.0.0.1:32791', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] }) });
    const j = await r.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
    return j.result;
  };
  window.ethereum = { isOysTestWallet: true, on(e, f) { (listeners[e] = listeners[e] || []).push(f); }, removeListener() {}, request: ({ method, params }) => call(method, params) };
  window.__oysSwitch = async (i) => { const a = await call('oys_switch', [i]); (listeners.accountsChanged || []).forEach((f) => f(a)); return a[0]; };
})();`;
const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const port = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-e2e-'));
const browser = spawn(edge, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 80 && !target; i++) {
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  } catch {}
  if (!target) await sleep(250);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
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
const cdp = (method, params = {}) => new Promise((r) => {
  const i = ++msgId;
  pend.set(i, r);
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
const pick = (label, valueOrText) =>
  ev(`(() => { const l = [...document.querySelectorAll('label.field')].find((x) => x.querySelector('span') && x.querySelector('span').textContent.trim() === ${JSON.stringify(label)}); if (!l) return false; const s = l.querySelector('select'); const o = [...s.options].find((x) => x.value === ${JSON.stringify(valueOrText)} || x.textContent.includes(${JSON.stringify(valueOrText)})); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const text = () => ev('document.body.innerText');
const safeNonce = async (safe) => (await (await fetch(`${API}/multisig/safe/${safe}`)).json()).nonce;
async function waitNonce(safe, n, ms = 120000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if ((await safeNonce(safe)) >= n) return true;
    await sleep(500);
  }
  throw new Error(`Safe ${safe} did not reach nonce ${n}`);
}
const setNonce = async (safe) => {
  const n = await safeNonce(safe);
  await setValue('.mg-nonce input', String(n));
  return n;
};
async function openSafe(safe, ownerIndex) {
  await ev(`window.__oysSwitch(${ownerIndex})`).catch(() => {});
  active = ownerIndex;
  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/multisig/${safe}` });
  await waitFor(`document.body.innerText.includes('Owners')`, 30000, 'safe page');
  await clickText('Connect wallet');
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Governance')`, 30000, 'Governance button');
}

await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Page.setBypassCSP', { enabled: true });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: PROVIDER });
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

const R = privateKeyToAccount(generatePrivateKey()).address;
const title = `E2E grant: 0.5 tOYS (${new Date().toISOString().slice(0, 16)})`;
try {
  await openSafe(govSafe, 0);
  await clickText('Governance');
  await sleep(300);
  check('governance Safe: "Governance" type offered, with queue actions', /Queue: pay tOYS from the timelock/.test(await ev(`document.querySelector('label.field select') ? document.querySelector('label.field select').innerText : ''`)));
  await pick('Action', 'queue-send');
  await setValue('.mg-main input[placeholder="0x…"]', R);
  await setValue('.mg-amt input', '0.5');
  await setValue('.mg-note input', title);
  const n1 = await setNonce(govSafe);
  await sleep(500);
  const prev = await text();
  check('preview: "Queue in Treasury timelock … (48 h): Send 0.5 tOYS to R"', prev.includes(`(48 h): Send 0.5 tOYS to ${R}`), prev.match(/Queue in[^\n]*/)?.[0]);
  await shot('gov-1-propose');
  await clickText('Sign and propose');
  await waitFor(`/1\\s*of 2 signed/.test(document.body.innerText)`, 30000, '1 of 2');
  check('queued for signatures: 1 of 2', true);
  await openSafe(govSafe, 1);
  await clickText('Sign', '.mg-queue button');
  await waitFor(`/2\\s*of 2 signed/.test(document.body.innerText)`, 30000, '2 of 2');
  check('owner 2 clicks Execute', await clickText('Execute', '.mg-queue button'));
  await waitNonce(govSafe, n1 + 1);
  let g = await govUntil((x) => x.operations.some((o) => o.title === title));
  let op = g.operations.find((o) => o.title === title);
  check('Governance API: the grant is queued with its title, ready in 48 hours', op && op.status === 'queued' && op.secondsLeft > 172000, op && `${op.status} ${op.secondsLeft}`);
  const signedBy = op ? op.queuedBy.signers.map((x) => x.owner).sort() : [];
  check('voting: signers recovered on chain = owners 1 and 2', JSON.stringify(signedBy) === JSON.stringify([owners[0].address, owners[1].address].map((x) => x.toLowerCase()).sort()), signedBy.join(','));
  check('the grant did not pay anything yet', (await net.pub.getBalance({ address: R })) === 0n);

  await openSafe(guardian, 2);
  await clickText('Governance');
  await pick('Action', 'cancel');
  await sleep(300);
  check('guardian Safe: only cancel and pause offered', !/Queue: pay/.test(await ev(`[...document.querySelectorAll('label.field select')][0].innerText`)));
  await pick('Queued operation', title);
  await setValue('.mg-note input', 'Guardian cancels the e2e grant');
  const n2 = await setNonce(guardian);
  await sleep(400);
  check('preview: cancel of the right operation', (await text()).includes(`Cancel queued operation ${op.id.slice(0, 10)}`));
  await clickText('Sign and propose');
  await waitFor(`/1\\s*of 1 signed/.test(document.body.innerText)`, 30000, '1 of 1');
  check('owner 3 clicks Execute on the guardian Safe', await clickText('Execute', '.mg-queue button'));
  await waitNonce(guardian, n2 + 1);
  g = await govUntil((x) => x.operations.some((o) => o.title === title && o.status === 'cancelled'));
  op = g.operations.find((o) => o.title === title);
  check('Governance API: the grant is cancelled by the Guardian Safe', op && op.status === 'cancelled' && op.cancelledBy && op.cancelledBy.safeLabel === 'Guardian Safe', op && op.status);

  await openSafe(guardian, 1);
  await clickText('Governance');
  await pick('Action', 'pause');
  await pick('Contract', 'e2e pause drill');
  await setValue('.mg-note input', 'Pause drill');
  const n3 = await setNonce(guardian);
  await sleep(400);
  check('preview: pause of the drill contract', /Pause Multi-Send V2 \(e2e pause drill\)/.test(await text()));
  await clickText('Sign and propose');
  await waitFor(`/1\\s*of 1 signed/.test(document.body.innerText)`, 30000, 'pause 1 of 1');
  check('owner 2 clicks Execute (pause)', await clickText('Execute', '.mg-queue button'));
  await waitNonce(guardian, n3 + 1);
  g = await govUntil((x) => x.pausable.some((p) => p.address === drill && p.paused));
  const pd = g.pausable.find((p) => p.address === drill);
  const live = g.pausable.find((p) => p.address !== drill);
  check('drill contract paused at once by the guardian; the live Multi-Send V2 still active', pd && pd.paused === true && pd.history[0] && /Paused by Guardian Safe/.test(pd.history[0].text) && live && live.paused === false, pd && pd.history.map((h) => h.text).join(' | '));
  const ms = await (await fetch(`${API}/multisend`)).json();
  check('Multi-Send page API: the live contract is not paused', ms.pause && ms.pause.paused === false);

  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/governance` });
  await waitFor(`document.body.innerText.includes(${JSON.stringify(title)})`, 30000, 'governance page');
  const card = await ev(`(() => { const c = [...document.querySelectorAll('.gv-op')].find((x) => x.innerText.includes(${JSON.stringify(title)})); return c ? c.innerText : ''; })()`);
  check('Governance page: the grant card shows its title, "Cancelled" and "by Guardian Safe"', /Cancelled/.test(card) && /by Guardian Safe/.test(card), card.slice(0, 160));
  await shot('gov-2-proposals');
  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/governance?tab=votes` });
  await waitFor(`/signed by/i.test(document.body.innerText)`, 30000, 'votes');
  await shot('gov-3-votes');
  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/governance?tab=pause` });
  await waitFor(`document.body.innerText.includes('e2e pause drill')`, 30000, 'pause tab');
  check('Governance page: drill shown as Paused with its history', /Paused by Guardian Safe/.test(await text()));
  await shot('gov-4-pause');
  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/governance` });
  await waitFor(`document.body.innerText.includes('Proposals')`, 30000, 'mobile');
  await shot('gov-5-mobile', { width: 390, height: 844 });
  check('no JavaScript errors on the pages', pageErrors.length === 0, pageErrors.join(' | '));
} catch (e) {
  check(`UI flow: ${e.message}`, false);
  await shot('gov-error', { full: false }).catch(() => {});
} finally {
  ws.close();
  browser.kill();
  helper.close();
  const reg = readRegistry(net);
  reg.governance.pausable = reg.governance.pausable.filter((p) => p.address !== drill);
  writeRegistry(net, reg);
}
results.finishedAt = new Date().toISOString();
results.drill = drill;
results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'governance-e2e.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.passed} of ${results.total} checks passed`);
process.exit(failures ? 1 : 0);
