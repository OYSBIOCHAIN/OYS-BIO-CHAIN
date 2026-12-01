import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');
const SHOTS = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(SHOTS)) {
  console.error('Usage: node store/make-store-assets.mjs <folder with the e2e screenshots, SHOT_SCALE=2, store build>');
  process.exit(2);
}
const need = ['3-home-tokens', '6-approve-unlimited', '9-permissions', '7-activity', '11-receive-qr', '10-nft-1155', '8-settings'];
for (const n of need) if (!fs.existsSync(path.join(SHOTS, `${n}.png`))) throw new Error(`missing ${n}.png in ${SHOTS}`);

const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
const font = pathToFileURL(path.join(SRC, 'fonts', 'HostGrotesk.woff2')).href;
const icon = pathToFileURL(path.join(SRC, 'icons', 'icon.png')).href;
const shot = (n) => pathToFileURL(path.join(SHOTS, `${n}.png`)).href;

const css = `
@font-face { font-family: "Host Grotesk"; src: url("${font}") format("woff2"); font-weight: 300 800; }
* { box-sizing: border-box; }
html, body { margin: 0; overflow: hidden; }
body { font-family: "Host Grotesk", "Segoe UI", system-ui, sans-serif; color: #fff;
  background: linear-gradient(135deg, #072e2b 0%, #0a4a45 60%, #0c5f5a 100%); }
.frame { width: 1280px; height: 800px; display: flex; align-items: center; position: relative; }
.copy { width: 560px; padding-left: 88px; flex: none; }
.brand { display: flex; align-items: center; gap: 12px; font-weight: 700; font-size: 22px; }
.brand img { width: 40px; height: 40px; display: block; }
.brand i { font-style: normal; font-weight: 500; color: #cfe7e2; }
h1 { font-size: 54px; line-height: 1.04; letter-spacing: -.02em; margin: 34px 0 18px; font-weight: 700; }
h1 em { font-style: normal; color: rgba(243, 247, 238, .6); }
p { font-size: 21px; line-height: 1.5; color: #cfe7e2; margin: 0 0 26px; max-width: 450px; }
ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
li { display: flex; gap: 12px; align-items: center; font-size: 17px; color: #e6f4f1; }
li::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: #b9f055; flex: none; }
.shots { flex: 1; display: flex; justify-content: center; align-items: center; gap: 28px; padding-right: 56px; }
.shot { width: 380px; height: 580px; border-radius: 26px; overflow: hidden; background: #f3f7ee; box-shadow: 0 40px 80px -30px rgba(0, 0, 0, .65), 0 0 0 1px rgba(255, 255, 255, .16); }
.shot img { width: 100%; height: 100%; display: block; }
.two .shot { width: 300px; height: 458px; }
.two .shot:nth-child(2) { margin-top: 70px; }
.foot { position: absolute; left: 88px; bottom: 30px; font-size: 13px; color: #9cc7bf; }
.tile { width: 440px; height: 280px; display: grid; place-items: center; text-align: center; }
.tile img { width: 72px; height: 72px; display: block; margin: 0 auto; }
.tile .name { font-size: 34px; font-weight: 700; margin-top: 14px; letter-spacing: -.01em; }
.tile .line { font-size: 15px; color: #cfe7e2; margin-top: 6px; }`;

const brand = `<div class="brand"><img src="${icon}" alt=""><span>OysBio <i>Wallet</i></span></div>`;
const frame = (title, text, bullets, shots) => `<div class="frame"><div class="copy">${brand}<h1>${title}</h1><p>${text}</p><ul>${bullets.map((b) => `<li>${b}</li>`).join('')}</ul></div>
  <div class="shots${shots.length > 1 ? ' two' : ''}">${shots.map((s) => `<div class="shot"><img src="${shot(s)}" alt=""></div>`).join('')}</div>
  <div class="foot">Screens from the OysBio Chain testnet. Testnet coins have no value.</div></div>`;

const ASSETS = [
  ['screenshot-1-home.png', 1280, 800, frame('All your <em>OYS</em> in one place', 'Coins and tokens on OysBio Chain, found for you. Mainnet and testnet in one wallet.', ['Tokens detected automatically', 'Send 25%, 50%, 75% or all of a balance', 'Keys encrypted in your browser'], ['3-home-tokens'])],
  ['screenshot-2-approve.png', 1280, 800, frame('Know what you <em>sign</em>', 'Every payment, contract call and signature waits for your approval, explained in plain words.', ['Unlimited approvals flagged in red', 'Fee shown before you confirm', 'Nothing moves without you'], ['6-approve-unlimited'])],
  ['screenshot-3-permissions.png', 1280, 800, frame('See who can <em>spend</em> your tokens', 'Find every contract allowed to move your tokens and revoke it. Your history comes straight from the explorer.', ['Full scan of the chain', 'Revoke in one tap', 'Transactions in and out'], ['9-permissions', '7-activity'])],
  ['screenshot-4-receive.png', 1280, 800, frame('Receive in <em>one scan</em>', 'Share your address as a QR code or copy it. The same address works on Mainnet and Testnet.', ['QR code made on your device', 'One address, both networks', 'Works with any EVM wallet'], ['11-receive-qr'])],
  ['screenshot-5-nft-settings.png', 1280, 800, frame('NFTs, auto-lock and <em>more</em>', 'Send ERC-721 and ERC-1155 items, and choose when the wallet locks itself: from 1 minute to 4 hours.', ['ERC-721 and ERC-1155', 'Auto-lock you control', 'Connected sites in one list'], ['10-nft-1155', '8-settings'])],
  ['promo-small-440x280.png', 440, 280, `<div class="tile"><div><img src="${icon}" alt=""><div class="name">OysBio Wallet</div><div class="line">The wallet for OysBio Chain</div></div></div>`],
];

const port = 9800 + Math.floor(Math.random() * 100);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-store-'));
const browser = spawn(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {}
    if (!page) await sleep(200);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await cdp('Page.enable');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-store-html-'));
  for (const [name, w, h, body] of ASSETS) {
    const file = path.join(tmp, `${name}.html`);
    fs.writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`);
    await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: pathToFileURL(file).href });
    await sleep(1500);
    const r = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
    fs.writeFileSync(path.join(HERE, name), Buffer.from(r.data, 'base64'));
    console.log(`${name} ${w}x${h}`);
  }
  ws.close();
} finally {
  browser.kill();
  await sleep(600);
  try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
}
