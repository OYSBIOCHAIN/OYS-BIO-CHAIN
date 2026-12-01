// Draws the pictures of the testnet stand-in coins (tUSDC, tUSDT, tETH, tBNB, tSOL, tBTC) in headless Edge or
// Chrome: our own simple coin marks in each asset's colour with a TEST label, not the issuers' logos. Writes
// contracts/test-assets/logos.json (small webp data URIs for contractURI) and a PNG of each for review.
//   node contracts/scripts/test-asset-logos.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-assets');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p));
if (!exe) throw new Error('No Edge or Chrome found.');
const port = 9850 + Math.floor(Math.random() * 100);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'logos-'));
const b = spawn(exe, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let t;
for (let i = 0; i < 80 && !t; i++) {
  t = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null);
  if (!t) await sleep(250);
}
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

const draw = `(() => {
  const S = 256, out = {};
  const coin = (fill, glyph) => {
    const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
    g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 4, 0, Math.PI * 2); g.fillStyle = fill; g.fill();
    g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 22, 0, Math.PI * 2); g.stroke();
    glyph(g);
    // TEST label: these are testnet stand-ins, never the real coins.
    g.fillStyle = '#0f2a24'; const w = 104, h = 34, x = (S - w) / 2, y = S - 62;
    g.beginPath(); g.roundRect(x, y, w, h, 17); g.fill();
    g.fillStyle = '#c4fa31'; g.font = '700 20px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('TEST', S / 2, y + h / 2 + 1);
    return c.toDataURL('image/webp', 0.86);
  };
  const text = (s, size, dy = 0, rot = 0) => (g) => { g.save(); g.translate(S / 2, S / 2 - 18 + dy); g.rotate(rot); g.fillStyle = '#ffffff'; g.font = '800 ' + size + 'px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, 0, 0); g.restore(); };
  out.tUSDC = coin('#2775ca', text('$', 120));
  out.tUSDT = coin('#26a17b', text('\\u20ae', 118));
  out.tBTC = coin('#f7931a', text('\\u20bf', 116, 0, 0.24));
  out.tETH = coin('#627eea', (g) => {
    const cx = S / 2, top = 46, mid = 118, bot = 176, w = 50;
    g.fillStyle = 'rgba(255,255,255,.95)'; g.beginPath(); g.moveTo(cx, top); g.lineTo(cx + w, mid); g.lineTo(cx, mid + 22); g.lineTo(cx - w, mid); g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,255,255,.7)'; g.beginPath(); g.moveTo(cx - w, mid + 10); g.lineTo(cx, mid + 32); g.lineTo(cx + w, mid + 10); g.lineTo(cx, bot); g.closePath(); g.fill();
  });
  out.tBNB = coin('#f0b90b', (g) => {
    g.save(); g.translate(S / 2, S / 2 - 18); g.rotate(Math.PI / 4); g.fillStyle = '#1e2026';
    g.fillRect(-18, -18, 36, 36);
    for (const [x, y] of [[-46, 0], [46, 0], [0, -46], [0, 46]]) g.fillRect(x - 13, y - 13, 26, 26);
    g.restore();
  });
  out.tSOL = coin('#121318', (g) => {
    const grad = g.createLinearGradient(60, 60, 200, 180); grad.addColorStop(0, '#9945ff'); grad.addColorStop(1, '#14f195'); g.fillStyle = grad;
    for (const y of [70, 106, 142]) { g.beginPath(); g.moveTo(86, y); g.lineTo(186, y); g.lineTo(170, y + 22); g.lineTo(70, y + 22); g.closePath(); g.fill(); }
  });
  return out;
})()`;
await cdp('Runtime.enable');
const r = await cdp('Runtime.evaluate', { expression: draw, returnByValue: true });
const logos = r.result.result.value;
for (const [k, v] of Object.entries(logos)) {
  fs.writeFileSync(path.join(OUT, `${k}.webp`), Buffer.from(v.split(',')[1], 'base64'));
  console.log(`${k}: ${v.length} chars`);
}
fs.writeFileSync(path.join(OUT, 'logos.json'), JSON.stringify(logos, null, 1) + '\n');
ws.close();
b.kill();
setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch {} process.exit(0); }, 600);
