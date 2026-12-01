import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatUnits, parseEther, parseUnits } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { args, network, loadAccount, wallet, readRegistry, artifact, ROOT } from '../scripts/net.mjs';

const a = args();
const EXPLORER = String(a.get('explorer', 'http://127.0.0.1:4000'));
const N = Number(a.get('recipients', 600));
const OUT = path.join(ROOT, 'contracts', 'results', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const net = network('testnet');
const reg = readRegistry(net);
const MS = reg.contracts.OysBioMultiSender.address;
const TUSD = reg.testTokens.TUSD.address;
const tAbi = artifact('MockERC20').abi;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { startedAt: new Date().toISOString(), checks: [], screenshots: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 160)}]` : ''}`);
};

const tester = privateKeyToAccount(generatePrivateKey());
const testerWallet = wallet(net, tester);
const deployer = wallet(net, loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer')));
console.log(`test wallet ${tester.address}`);
await net.pub.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ to: tester.address, value: parseEther(String(Math.max(100, Math.ceil(N * 0.05)))) }) });
await net.pub.waitForTransactionReceipt({ hash: await deployer.writeContract({ address: TUSD, abi: tAbi, functionName: 'mint', args: [tester.address, parseUnits('10000', 6)] }) });
const requests = [];
const helper = http.createServer(async (req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'content-type': 'application/json' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  let body = '';
  for await (const c of req) body += c;
  const { id, method, params = [] } = JSON.parse(body);
  requests.push(method);
  const reply = (result, error) => res.writeHead(200, cors).end(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }));
  try {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return reply([tester.address.toLowerCase()]);
    if (method === 'eth_chainId') return reply('0x' + net.info.chainId.toString(16));
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return reply(null);
    if (method === 'eth_sendTransaction') {
      const t = params[0];
      const hash = await testerWallet.sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n, gas: t.gas ? BigInt(t.gas) : undefined });
      return reply(hash);
    }
    const r = await fetch(net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    res.writeHead(200, cors).end(await r.text());
  } catch (e) {
    reply(null, { code: -32000, message: e.shortMessage || e.message });
  }
});
await new Promise((r) => helper.listen(32790, '127.0.0.1', r));
const PROVIDER = `(() => {
  const listeners = {};
  window.ethereum = {
    isOysTestWallet: true,
    on(e, f) { (listeners[e] = listeners[e] || []).push(f); },
    removeListener() {},
    async request({ method, params }) {
      const r = await fetch('http://127.0.0.1:32790', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] }) });
      const j = await r.json();
      if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
      return j.result;
    },
  };
})();`;

const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const port = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-e2e-'));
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
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
  return r.result?.result?.value;
};
async function shot(name, { width = 1440, height = 1000, full = true } = {}) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
  await sleep(600);
  const params = { format: 'png' };
  if (full) {
    await ev('window.scrollTo(0, 0)');
    await sleep(300);
    const h = await ev('document.documentElement.scrollHeight');
    params.clip = { x: 0, y: 0, width, height: Math.min(h, 7000), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const r = await cdp('Page.captureScreenshot', params);
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
  results.screenshots.push(path.relative(ROOT, file));
  const hs = await ev('document.documentElement.scrollWidth - innerWidth');
  check(`screenshot ${name}: no horizontal scroll`, hs <= 0, hs);
}
async function waitFor(expr, ms = 60000, label = expr) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ev(expr).catch(() => false)) return true;
    await sleep(400);
  }
  throw new Error(`timeout waiting for ${label}`);
}
const clickText = (text, sel = 'button') =>
  ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.trim().includes(${JSON.stringify(text)}) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
const setValue = (sel, value) =>
  ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
const text = () => ev('document.body.innerText');

await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Page.setBypassCSP', { enabled: true });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: PROVIDER });
await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

try {
  const mainnetHas = !!(readRegistry(network('mainnet')).contracts || {}).OysBioMultiSender;
  await cdp('Page.navigate', { url: `${EXPLORER}/multisend` });
  if (mainnetHas) {
    await waitFor(`!!document.querySelector('.ms-grid')`, 20000, 'mainnet page');
    check('Mainnet: page is available (contract registered in chain/mainnet/contracts.json)', true);
    await shot('ms-0-mainnet', { full: false });
  } else {
    await waitFor(`document.body.innerText.includes('not available')`, 20000, 'mainnet notice');
    check('Mainnet: page says Multi-Send is not available (no contract deployed)', true);
    await shot('ms-0-mainnet-not-available', { full: false });
  }

  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/multisend` });
  await waitFor(`!!document.querySelector('.ms-grid')`, 20000, 'page');
  await shot('ms-1-start', { full: false });
  await clickText('Connect wallet');
  await waitFor(`!!document.querySelector('.ms-from')`, 20000, 'connected');
  await clickText('Amount per recipient');
  const recips = Array.from({ length: N }, () => privateKeyToAccount(generatePrivateKey()).address);
  const amounts = recips.map((_, i) => (0.01 + (i % 5) * 0.005).toFixed(3));
  const lines = recips.map((r, i) => `${r},${amounts[i]}`);
  lines.splice(3, 0, 'not-an-address,1', '0x0000000000000000000000000000000000000000,1', `${recips[0]},0.5`, `${recips[1]},0`);
  await setValue('textarea', 'address,amount\n' + lines.join('\n'));
  await clickText('Load list');
  await waitFor(`document.querySelectorAll('.ms-table tbody tr').length > 0`, 10000, 'table');
  const t1 = await text();
  check('invalid rows are highlighted: bad address, zero address, duplicate, zero amount', /Not a valid address/.test(t1) && /Zero address/.test(t1) && /Duplicate of row/.test(t1) && /greater than 0/.test(t1));
  check(`counts: ${N + 4} recipients, 4 with errors`, t1.includes(`${(N + 4).toLocaleString('en-US')}\nrecipients`) || t1.replace(/\s+/g, ' ').includes(`${(N + 4).toLocaleString('en-US')} recipients`), t1.match(/[\d,]+\s+recipients/)?.[0]);
  await shot('ms-2-list-with-errors');
  await clickText('Remove rows with errors');
  await sleep(300);
  const t2 = await text();
  check('after removing the bad rows: no errors, the estimate button is enabled', /0\s+with errors/.test(t2) && (await ev(`!![...document.querySelectorAll('button')].find((b) => b.textContent.includes('Estimate gas') && !b.disabled)`)));
  await setValue('.ms-share select', '0.25');
  await clickText('Estimate gas and prepare');
  await waitFor(`!!document.querySelector('.ms-preview')`, 600000, 'plan');
  const batches = await ev(`document.querySelectorAll('.ms-preview + .table-wrap tbody tr').length`);
  check('large list split into several transactions by gas (25% of a block each)', batches >= 3, `${batches} batches`);
  await shot('ms-3-preview');
  const sendBtnDisabled = await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Send '))?.disabled`);
  check('sending needs the explicit confirmation tick', sendBtnDisabled === true);
  await ev(`(() => { const c = document.querySelector('.ms-confirm input'); c.click(); return c.checked; })()`);
  await clickText('Send ');
  await waitFor(`document.querySelectorAll('.ms-bar').length > 0`, 10000, 'progress');
  await sleep(2500);
  await ev(`document.querySelector('.ms-bar').scrollIntoView({ block: 'start' })`);
  await shot('ms-4-progress', { full: false });
  await waitFor(`document.body.innerText.includes('Done') || document.body.innerText.includes('Failed')`, 1800000, 'all batches');
  const t3 = await text();
  check('every batch confirmed, with its own transaction link', /Done/.test(t3) && !/Failed/.test(t3) && (await ev(`new Set([...document.querySelectorAll('.ms-main a[href*="/tx/"]')].map((a) => a.href)).size`)) === batches);
  await shot('ms-5-native-done');
  let wrong = 0;
  for (const i of [0, 1, 2, Math.floor(N / 2), N - 1]) {
    const want = parseEther(amounts[i]);
    if ((await net.pub.getBalance({ address: recips[i] })) !== want) wrong++;
  }
  check('recipients received their amounts (on chain)', wrong === 0, `${wrong} wrong of 5 sampled`);

  await clickText('Close');
  await clickText('ERC-20 token');
  await setValue('.ms-inline input', TUSD);
  await clickText('Load');
  await waitFor(`document.body.innerText.includes('tUSD')`, 20000, 'token');
  await clickText('Same amount for everyone');
  await setValue('.ms-amount input', '2.5');
  const tr = Array.from({ length: 40 }, () => privateKeyToAccount(generatePrivateKey()).address);
  await setValue('textarea', tr.join('\n'));
  await clickText('Load list');
  await sleep(400);
  await clickText('Estimate gas and prepare');
  await waitFor(`!!document.querySelector('.ms-approve')`, 60000, 'approval step');
  const appr = await ev(`document.querySelector('.ms-approve') && document.querySelector('.ms-approve').innerText`);
  check('ERC-20: approval of exactly the total (100 tUSD) is asked first', /approve exactly\s+100\s+tUSD/i.test(appr || ''), (appr || '').slice(0, 90));
  await ev(`document.querySelector('.ms-approve').scrollIntoView({ block: 'center' })`);
  await shot('ms-6-token-approval', { full: false });
  await clickText('Approve 100');
  await waitFor(`!!document.querySelector('.ms-preview')`, 120000, 'token plan');
  const allowance = await net.pub.readContract({ address: TUSD, abi: tAbi, functionName: 'allowance', args: [tester.address, MS] });
  check('allowance on chain is exactly 100 tUSD (never unlimited)', allowance === parseUnits('100', 6), formatUnits(allowance, 6));
  await ev(`document.querySelector('.ms-confirm input').click()`);
  await clickText('Send ');
  await waitFor(`document.body.innerText.includes('Done') || document.body.innerText.includes('Failed')`, 180000, 'token batches');
  check('ERC-20 batch confirmed', /Done/.test(await text()) && !/Failed/.test(await text()));
  await shot('ms-7-token-done');
  const tb = await net.pub.readContract({ address: TUSD, abi: tAbi, functionName: 'balanceOf', args: [tr[39]] });
  check('token recipient received 2.5 tUSD', tb === parseUnits('2.5', 6));
  const left = await net.pub.readContract({ address: TUSD, abi: tAbi, functionName: 'allowance', args: [tester.address, MS] });
  check('allowance fully used (0 left)', left === 0n);

  await shot('ms-8-phone', { width: 390, height: 844, full: false });
  check('no script errors on the page', pageErrors.length === 0, pageErrors.join(' | '));
} catch (e) {
  check('scenario completed', false, e.message);
  await shot('ms-error').catch(() => {});
} finally {
  ws.close();
  browser.kill();
  helper.close();
  results.walletRequests = [...new Set(requests)];
  results.tester = tester.address;
  results.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'testnet-e2e-ui.json'), JSON.stringify(results, null, 2));
  console.log(`${results.checks.filter((c) => c.ok).length} of ${results.checks.length} checks passed`);
  setTimeout(() => process.exit(failures ? 1 : 0), 500);
}
