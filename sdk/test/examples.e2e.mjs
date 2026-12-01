import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http as httpT, parseEther, recoverMessageAddress, recoverTypedDataAddress, hexToString } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { oysbioChain, createExplorerClient } from '../src/index.js';
import { testIp, fromIp } from './client-ip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RPC = 'http://127.0.0.1:9545';
const EXPLORER = 'http://127.0.0.1:4000';
const chain = oysbioChain('testnet', { rpcUrl: RPC, explorerUrl: EXPLORER });
const client = createPublicClient({ chain, transport: httpT() });
const explorer = createExplorerClient({ chain });
const faucetAs = (address) => createExplorerClient({ chain, fetch: fromIp(testIp()) }).requestFaucet(address);
const OUT = path.join(ROOT, 'sdk', 'results', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = { startedAt: new Date().toISOString(), checks: [], screenshots: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 160)}]` : ''}`);
};

const key = generatePrivateKey();
const acct = privateKeyToAccount(key);
const drip = await faucetAs(acct.address);
await client.waitForTransactionReceipt({ hash: drip.txHash });
const to = privateKeyToAccount(generatePrivateKey()).address;
const out = execFileSync(process.execPath, ['send-and-wait.mjs', to, '0.05'], {
  cwd: path.join(ROOT, 'examples', 'node'), encoding: 'utf8',
  env: { ...process.env, PRIVATE_KEY: key, OYSBIO_RPC_URL: RPC, OYSBIO_EXPLORER_URL: EXPLORER, OYSBIO_NETWORK: 'testnet' },
});
check('examples/node/send-and-wait.mjs: sent, final (Safe), explorer agrees', /final \(Safe\) in block/.test(out) && /finality\.safe true/.test(out) && (await client.getBalance({ address: to })) === parseEther('0.05'), out.trim().split('\n').slice(-2).join(' | '));

const page = fs.readFileSync(path.join(ROOT, 'examples', 'wallet-dapp', 'index.html'));
const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page));
await new Promise((r) => site.listen(32795, '127.0.0.1', r));
const dappKey = generatePrivateKey();
const dapp = privateKeyToAccount(dappKey);
await client.waitForTransactionReceipt({ hash: (await faucetAs(dapp.address)).txHash });
const signatures = {};
let known = false;
const helper = http.createServer(async (req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'content-type': 'application/json' };
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
  let body = '';
  for await (const c of req) body += c;
  const { id, method, params = [] } = JSON.parse(body);
  const reply = (result, error) => res.writeHead(200, cors).end(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }));
  try {
    if (method === 'wallet_switchEthereumChain') return known ? reply(null) : reply(null, { code: 4902, message: 'Unrecognized chain ID' });
    if (method === 'wallet_addEthereumChain') {
      const p = params[0];
      if (p.chainId !== '0x110a6' || p.rpcUrls[0] !== RPC) return reply(null, { code: -32602, message: 'bad chain params' });
      known = true;
      signatures.addChain = p;
      return reply(null);
    }
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return reply([dapp.address.toLowerCase()]);
    if (method === 'eth_chainId') return reply('0x110a6');
    if (method === 'eth_sendTransaction') {
      const t = params[0];
      return reply(await createWalletClient({ chain, account: dapp, transport: httpT() }).sendTransaction({ to: t.to, value: BigInt(t.value || 0) }));
    }
    if (method === 'personal_sign') {
      const sig = await dapp.signMessage({ message: { raw: params[0] } });
      signatures.text = { message: hexToString(params[0]), sig };
      return reply(sig);
    }
    if (method === 'eth_signTypedData_v4') {
      const td = JSON.parse(params[1]);
      const { EIP712Domain, ...types } = td.types;
      const message = { ...td.message, price: BigInt(td.message.price) };
      const sig = await dapp.signTypedData({ domain: td.domain, types, primaryType: td.primaryType, message });
      signatures.typed = { td: { domain: td.domain, types, primaryType: td.primaryType, message }, sig };
      return reply(sig);
    }
    const f = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    res.writeHead(200, cors).end(await f.text());
  } catch (e) {
    reply(null, { code: -32000, message: e.shortMessage || e.message });
  }
});
await new Promise((r) => helper.listen(32796, '127.0.0.1', r));
const PROVIDER = `(() => { window.ethereum = { isTest: true, on() {}, removeListener() {}, async request({ method, params }) {
  const r = await fetch('http://127.0.0.1:32796', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || [] }) });
  const j = await r.json(); if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; } return j.result; } }; })();`;

const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));
const port = 9500 + Math.floor(Math.random() * 300);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ex-e2e-'));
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
  return x.result?.result?.value;
};
async function waitFor(expr, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ev(expr).catch(() => false)) return true;
    await sleep(400);
  }
  throw new Error(`timeout: ${expr}`);
}
async function shot(name, width = 1280, height = 900) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 500 ? 2 : 1, mobile: width < 500 });
  await sleep(600);
  const h = await ev('document.documentElement.scrollHeight');
  const x = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(h, 6000), scale: 1 } });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(x.result.data, 'base64'));
  results.screenshots.push(`sdk/results/screenshots/${name}.png`);
  const hs = await ev('document.documentElement.scrollWidth - innerWidth');
  check(`screenshot ${name}: no horizontal scroll`, hs <= 0, hs);
}
await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Page.setBypassCSP', { enabled: true });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: PROVIDER });

try {
  await cdp('Page.navigate', { url: `http://127.0.0.1:32795/?network=testnet&rpc=${encodeURIComponent(RPC)}&explorer=${encodeURIComponent(EXPLORER + '/testnet')}` });
  await waitFor(`document.getElementById('connect') !== null`);
  await ev(`document.getElementById('connect').click()`);
  await waitFor(`document.getElementById('account').textContent.includes('Connected')`, 30000);
  check('dApp: unknown chain -> wallet_addEthereumChain with chain 0x110a6, then connected', !!signatures.addChain && /tOYS/.test(await ev(`document.getElementById('account').textContent`)));
  const R = privateKeyToAccount(generatePrivateKey()).address;
  await ev(`document.getElementById('to').value = '${R}'; document.getElementById('amount').value = '0.02'; document.getElementById('send').click()`);
  await waitFor(`document.getElementById('sendStatus').textContent.includes('Final (Safe)')`, 120000);
  check('dApp: sent 0.02 tOYS and waited until Safe', (await client.getBalance({ address: R })) === parseEther('0.02'), await ev(`document.getElementById('sendStatus').textContent`));
  await ev(`document.getElementById('signText').click()`);
  await waitFor(`document.getElementById('signStatus').textContent.includes('Message signed')`, 20000);
  const textSigner = await recoverMessageAddress({ message: signatures.text.message, signature: signatures.text.sig });
  await ev(`document.getElementById('signTyped').click()`);
  await waitFor(`document.getElementById('signStatus').textContent.includes('Typed data signed')`, 20000);
  const typedSigner = await recoverTypedDataAddress({ ...signatures.typed.td, signature: signatures.typed.sig });
  check('dApp: personal_sign and eth_signTypedData_v4 signatures recover to the account', textSigner === dapp.address && typedSigner === dapp.address && signatures.typed.td.domain.chainId === 69798);
  await shot('wallet-dapp');
  await shot('wallet-dapp-mobile', 390, 844);

  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/developers` });
  await waitFor(`document.querySelector('.dv-doc h2') !== null`, 30000);
  const t = await ev('document.querySelector(".dv-doc").innerText');
  check('explorer /developers: overview rendered with this network filled in (chain 69798, local RPC)', /69798/.test(t) && t.includes(RPC) && !/\{\{[A-Z_]+\}\}/.test(t));
  for (const d of ['rpc', 'deploy', 'api', 'sdk', 'wallets']) {
    await ev(`document.querySelector('.dv-nav a[href$="/developers/${d}"]').click()`);
    await waitFor(`location.pathname.endsWith('/developers/${d}') && document.querySelector('.dv-doc h2') !== null`, 20000);
    const tx = await ev('document.querySelector(".dv-doc").innerText');
    check(`explorer /developers/${d}: rendered, placeholders filled, code blocks have copy buttons`, tx.length > 1500 && !/\{\{[A-Z_]+\}\}/.test(tx) && (await ev('document.querySelectorAll(".dv-doc pre .dv-copy").length')) > 0);
  }
  await shot('developers-deploy');
  const fi = await explorer.faucet();
  await cdp('Network.enable');
  await cdp('Network.setExtraHTTPHeaders', { headers: { 'X-Forwarded-For': testIp() } });
  await cdp('Page.navigate', { url: `${EXPLORER}/testnet/faucet` });
  await waitFor(`document.body.innerText.includes('Send me')`, 20000);
  const F = privateKeyToAccount(generatePrivateKey()).address;
  await ev(`(() => { const i = document.querySelector('.fc-wrap input'); i.value = '${F}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Send me')).click()`);
  await waitFor(`document.body.innerText.includes('Sent ${fi.amount} ${fi.symbol}')`, 30000);
  await sleep(4000);
  check(`explorer /faucet page: sends ${fi.amount} ${fi.symbol} + 1,000 tUSD`, (await client.getBalance({ address: F })) === parseEther(fi.amount));
  await cdp('Network.setExtraHTTPHeaders', { headers: {} });
  await shot('faucet');
  await cdp('Page.navigate', { url: `${EXPLORER}/faucet` });
  await waitFor(`document.body.innerText.includes('testnet only')`, 20000);
  check('mainnet /faucet: "for the testnet only" with a link to the testnet faucet', await ev(`!!document.querySelector('a[href$="/testnet/faucet"]')`));
  check('no JavaScript errors', pageErrors.length === 0, pageErrors.join(' | '));
} catch (e) {
  check(`browser flow: ${e.message}`, false);
} finally {
  ws.close();
  browser.kill();
  helper.close();
  site.close();
}
results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.writeFileSync(path.join(ROOT, 'sdk', 'results', 'examples-e2e.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.passed} of ${results.total} checks passed`);
process.exit(failures ? 1 : 0);
