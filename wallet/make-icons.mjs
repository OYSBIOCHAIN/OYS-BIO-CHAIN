// Extension icons, logo and coin pictures from the OYS BIO CHAIN logo package (oys-bio-chain-logo/).
//   icons/logo-horizontal.svg, logo-stacked.svg   the logo (on-dark) for the popup
//   icons/rings-line.svg                          drawn here by hand: the logo's rings as one fine line (balance card)
//   icons/icon-16.png, icon-32.png   the package's own favicons (drawn for those sizes)
//   icons/icon-48.png, icon-128.png  the app icon; 128 holds 96 px of art, as the Chrome Web Store asks
//   icons/icon.png                   the app icon at 256 px (store pictures, wallet page)
//   icons/coin.png                   icons/coin.svg (the coin: forest disc with the symbol) at 256 px
// The coin is also copied to the explorer (brand/oys-coin.svg, oys-coin.png) so the coin looks the same everywhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(HERE, '..', 'oys-bio-chain-logo');
const OUT = path.join(HERE, 'src', 'icons');
const EXPLORER_BRAND = path.join(HERE, '..', 'explorer', 'web', 'public', 'brand');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
const port = 9800 + Math.floor(Math.random() * 80);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-icons-'));
const browser = spawn(exe, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
let t;
for (let i = 0; i < 80 && !t; i++) { t = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null); if (!t) await sleep(250); }
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const uri = (file, type) => `data:${type};base64,` + fs.readFileSync(file).toString('base64');
await cdp('Page.enable');
await cdp('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
async function shot(src, size, art, out) {
  await cdp('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
  const html = `<html><body style="margin:0;background:transparent;display:grid;place-items:center;width:${size}px;height:${size}px"><img src="${src}" style="width:${art}px;height:${art}px;display:block"></body></html>`;
  await cdp('Page.navigate', { url: 'data:text/html;base64,' + Buffer.from(html).toString('base64') });
  await sleep(700);
  const s = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
  fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
}
const app = uri(path.join(PKG, 'svg', 'oys-bio-chain-app-icon.svg'), 'image/svg+xml');
const coin = uri(path.join(OUT, 'coin.svg'), 'image/svg+xml');
// the logo itself, as the package ships it: horizontal in the header, stacked on the welcome and unlock screens
fs.copyFileSync(path.join(PKG, 'svg', 'oys-bio-chain-logo-horizontal-on-dark.svg'), path.join(OUT, 'logo-horizontal.svg'));
fs.copyFileSync(path.join(PKG, 'svg', 'oys-bio-chain-logo-stacked-on-dark.svg'), path.join(OUT, 'logo-stacked.svg'));
fs.copyFileSync(path.join(PKG, 'favicon', 'favicon-16.png'), path.join(OUT, 'icon-16.png'));
fs.copyFileSync(path.join(PKG, 'favicon', 'favicon-32.png'), path.join(OUT, 'icon-32.png'));
await shot(app, 48, 48, path.join(OUT, 'icon-48.png'));
await shot(app, 128, 96, path.join(OUT, 'icon-128.png'));
await shot(app, 256, 256, path.join(OUT, 'icon.png'));
await shot(coin, 256, 256, path.join(OUT, 'coin.png'));
ws.close();
browser.kill();
await sleep(500);
try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
fs.copyFileSync(path.join(OUT, 'coin.svg'), path.join(EXPLORER_BRAND, 'oys-coin.svg'));
fs.copyFileSync(path.join(OUT, 'coin.png'), path.join(EXPLORER_BRAND, 'oys-coin.png'));
console.log('icons: ' + fs.readdirSync(OUT).join(', ') + '; explorer brand/oys-coin.svg and .png updated');
