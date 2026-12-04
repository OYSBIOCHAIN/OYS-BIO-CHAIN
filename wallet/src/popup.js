import qrcode from 'qrcode-generator';
import MARKET from './core/market-assets.json';
import { toAmount, priceKeyOf, valueOf, summarize, money, moneyChange, pct, fiatOf } from './core/portfolio-core.js';

const app = document.getElementById('app');
const approveMode = new URLSearchParams(location.search).has('approve');
const SOON = typeof __OYS_SOON__ === 'undefined' ? true : __OYS_SOON__;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const trim = (v, d = 6) => {
  const [i, f = ''] = String(v).split('.');
  const frac = f.slice(0, d).replace(/0+$/, '');
  return Number(i).toLocaleString('en-US') + (frac ? '.' + frac : '');
};
const units = (raw, decimals = 18, d = 6) => {
  const neg = String(raw).startsWith('-');
  const s = String(raw).replace('-', '').padStart(decimals + 1, '0');
  const whole = decimals ? s.slice(0, -decimals) : s;
  const frac = decimals ? s.slice(-decimals) : '';
  const out = trim(`${whole}.${frac}`, d);
  return (neg ? '-' : '') + (out === '0' && BigInt(raw) !== 0n ? `<${'0.'.padEnd(d + 1, '0')}1` : out);
};
// a decimal amount as whole units of the smallest denomination (null when it does not fit the decimals)
const toUnits = (txt, d) => {
  const m = String(txt || '').trim().match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (!m[1] && !m[2]) || (m[2] || '').length > d) return null;
  return BigInt((m[1] || '0') + (m[2] || '').padEnd(d, '0'));
};
const BR_NAMES = { relay: 'Relay', across: 'Across', debridge: 'deBridge', near: 'NEAR Intents' };
const brTime = (s) => (s == null ? '—' : s < 60 ? `~${Math.max(1, Math.round(s))} s` : s < 3600 ? `~${Math.round(s / 60)} min` : `~${Math.round(s / 3600)} h`);
const brUsd = (v) => (v == null ? '—' : v < 0.01 ? '< $0.01' : `$${v.toFixed(2)}`);
const feeText = (v) => (Number(v) > 0 && trim(v, 9) === '0' ? 'less than 0.000000001' : trim(v, 9));
const ago = (ms) => {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const tone = (text) => {
  let h = 0;
  for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) % 6;
  return h;
};

const PATHS = {
  send: 'M7 17 17 7M9 7h8v8',
  receive: 'M17 7 7 17M15 17H7V9',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  down: 'M6 9l6 6 6-6',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  image: 'M4 5h16v14H4zM4 16l4-4 4 4 3-3 5 5M15.5 9.5h.01',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  coins: 'M9 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10M14.5 10.2A5 5 0 1 1 10 19',
  code: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5',
  back: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  swap: 'M7 7h11l-3-3M17 17H6l3 3',
  bridge: 'M3 17V9M21 17V9M3 11c3 4 6 4 9 0 3 4 6 4 9 0M3 17h18',
  lock: 'M7.5 11V8a4.5 4.5 0 0 1 9 0v3M5.5 11h13v9.5h-13z',
  key: 'M8 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8M12 12h9M18 12v3M21 12v2',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6',
  words: 'M4 6h16M4 12h16M4 18h10',
  wallet: 'M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4zM4 7l11-3v3M16 13.5h.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  more: 'M12 5.5h.01M12 12h.01M12 18.5h.01',
  close: 'M6 6l12 12M18 6 6 18',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14M20 20l-4-4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
};
const ic = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[n]}"/></svg>`;
function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const pad = 4;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + pad} ${r + pad}h1v1h-1z`;
  return `<svg class="qr" viewBox="0 0 ${n + pad * 2} ${n + pad * 2}" role="img" aria-label="QR code of your address" shape-rendering="crispEdges"><rect width="${n + pad * 2}" height="${n + pad * 2}" fill="#ffffff"/><path d="${d}" fill="#0b2b26"/></svg>`;
}
const media = new Map();
const mediaKey = (x) => `${st ? st.network.key : ''}:${x.token.toLowerCase()}:${x.tokenId}`;
const nftArt = (x, cls = 'nft-art') => {
  const m = media.get(mediaKey(x));
  return m && m.image ? `<span class="${cls} has-img"><img src="${esc(m.image)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>` : `<span class="${cls}">${esc((x.symbol || x.name).slice(0, 4).toUpperCase())}</span>`;
};
function loadMedia(list) {
  for (const x of list.slice(0, 24)) {
    const k = mediaKey(x);
    if (media.has(k)) continue;
    media.set(k, null);
    call('nftMedia', { token: x.token, tokenId: x.tokenId, kind: x.kind }).then((m) => {
      media.set(k, m);
      if (m && (m.image || m.name)) {
        if (view.name === 'home' && tab === 'nfts') { const l = document.getElementById('list'); if (l) l.innerHTML = listHtml(); }
        else if (view.name === 'nft' && view.nft && mediaKey(view.nft) === k && !busy) render();
      }
    }).catch(() => {});
  }
}

async function call(action, args) {
  const r = await chrome.runtime.sendMessage({ type: 'oys-ui', action, args });
  if (!r || r.error) throw new Error(r ? r.error : 'The wallet did not answer.');
  return r;
}

let st = null;
// popup.html?view=importJson (or startJson before a wallet exists) opens the keystore import in a browser tab, because
// a file window can close the popup
const tabView = new URLSearchParams(location.search).get('view');
const inTab = ['importJson', 'startJson'].includes(tabView);
if (inTab) document.documentElement.classList.add('in-tab');
let view = { name: inTab ? tabView : 'home' };
let tab = 'tokens';
let note = null;
let busy = false;
let pf = null;
let feed = null;
let pfKey = '';
let px = null; // market prices (GET /api/prices of the OysBio explorer), for the value of balances (0.7.0)

// Money (0.7.0): the price of the coin and of a token on the network in use, from market-assets.json (the same list
// as the app's Portfolio page). OYS on Mainnet and its wrapped token are priced once an OysBio DeFi pool gives OYS a
// price; Testnet coins and unknown tokens have none.
function priceKey(token) {
  const n = st.network;
  if (n.testnet) return null;
  if (n.oysbio) return !token || (n.dex && same(token, n.dex.woys)) ? 'oys' : null;
  return priceKeyOf(MARKET, n.key, token || null);
}
const fiatNow = () => fiatOf(MARKET, st.fiat);
const moveTone = (x) => (x == null ? '' : x > 0 ? ' up' : x < 0 ? ' down' : '');
// the value of a balance and its 24-hour move, as one small line under the amount ('' without a price)
function valueLine(raw, decimals, token) {
  const v = px ? valueOf(toAmount(raw, decimals), priceKey(token), px, st.fiat) : null;
  if (!v) return '';
  return `<span class="val">${esc(money(v.value, fiatNow()))}${v.change24h != null ? ` <span class="chg${moveTone(v.change24h)}">${esc(pct(v.change24h))}</span>` : ''}</span>`;
}
// the network's total in money under the coin balance on the home card, with its 24-hour move
function fiatTotalHtml() {
  if (!pf || !px || st.network.testnet) return '';
  const rows = [{ amount: toAmount(pf.balance, 18), price: priceKey(null) }, ...pf.tokens.map((t) => ({ amount: toAmount(t.balance, t.decimals), price: priceKey(t.address) }))];
  const s = summarize(rows, px, st.fiat);
  const priced = rows.some((r) => r.amount > 0 && valueOf(r.amount, r.price, px, st.fiat));
  if (!priced && rows.some((r) => r.amount > 0)) return '<div class="fiat muted-band">No market price yet</div>';
  return `<div class="fiat" id="fiat"><span>${esc(money(s.total, fiatNow()))}</span>${s.change24h ? `<span class="chg${moveTone(s.change24h.value)}">${esc(moneyChange(s.change24h.value, fiatNow()))} (${esc(pct(s.change24h.pct))}) today</span>` : ''}</div>`;
}

// The OYS BIO CHAIN logo (horizontal, on-dark) heads every screen; screens without the network controls also name
// the product. Welcome and unlock show the stacked logo instead (hero below).
const top = (withControls) => `
  <header class="top">
    <div class="brand"><img class="lockup" src="icons/logo-horizontal.svg" alt="OYS BIO CHAIN">${withControls ? '' : '<span class="product">Wallet</span>'}</div>
    ${withControls ? `
      <button class="pill net-pill" data-act="net-open" type="button" aria-haspopup="dialog" aria-label="Network: ${esc(st.network.name)}. Change network" title="Change network">${netIcon(st.network, 'mini')}<span class="nm">${esc(st.network.oysbio && st.network.testnet ? 'Testnet' : st.network.short || st.network.name)}</span>${ic('down')}</button>
      <button class="pill icon" data-act="lock" type="button" aria-label="Lock" title="Lock the wallet">${ic('lock')}</button>` : ''}
  </header>`;

// ---- The network picker (0.6.2): a sheet like the big wallets have, in place of the browser's own drop-down list.
// Search, each network with its icon, the one in use marked, a menu per network (RPC, explorer, remove), test networks
// behind a switch, and "Add a custom network" at the foot. ----
// Built-in networks show their own logo, bundled in icons/chain-<key>.png (the extension loads no picture from the
// web: img-src 'self' data:); OysBio shows its coin; added networks a tone from their name.
const LOGO = new Set(['ethereum', 'base', 'arbitrum', 'optimism', 'bsc', 'robinhood']);
function netIcon(n, cls = '') {
  if (n.oysbio) return `<span class="nic coin ${cls}${n.testnet ? ' test' : ''}" aria-hidden="true"><img src="icons/coin.svg" alt=""></span>`;
  if (LOGO.has(n.key)) return `<span class="nic logo ${cls}" aria-hidden="true"><img src="icons/chain-${n.key}.png" alt=""></span>`;
  const t = String(n.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
  return `<span class="nic c${tone(n.name)} ${cls}" aria-hidden="true">${esc(t)}</span>`;
}
let netSheet = null; // { q: search text, menu: key of the network whose menu is open }
let showTest = (() => { try { return localStorage.getItem('oys_show_test') !== '0'; } catch { return true; } })();
function netRows() {
  const q = netSheet.q.trim().toLowerCase();
  const hit = (n) => !q || [n.name, n.short, n.symbol, String(n.id)].some((x) => String(x || '').toLowerCase().includes(q));
  const row = (n) => {
    const on = n.key === st.network.key;
    const open = netSheet.menu === n.key;
    // only an https explorer becomes a link (the background accepts no other; this is a second guard)
    const explorer = /^https:\/\/[^\s"'<>]+$/i.test(String(n.explorer || '')) ? n.explorer : '';
    return `<div class="nrow${on ? ' on' : ''}${open ? ' open' : ''}">
      <button class="nrow-main" type="button" data-act="net-pick" data-key="${esc(n.key)}"${on ? ' aria-current="true"' : ''}>${netIcon(n)}<span class="grow"><b>${esc(n.name)}</b><span class="small muted">${esc(n.symbol)} · Chain ID ${esc(n.id)}${n.rpcCustom ? ' · your RPC' : ''}</span></span>${on ? `<span class="ncheck" aria-label="In use">${ic('check')}</span>` : ''}</button>
      <button class="nmore" type="button" data-act="net-menu" data-key="${esc(n.key)}" aria-label="More for ${esc(n.name)}" aria-expanded="${open}" aria-haspopup="menu">${ic('more')}</button>
      ${open ? `<div class="nmenu" role="menu">
        <button role="menuitem" type="button" data-act="net-edit" data-key="${esc(n.key)}">${ic('edit')}Edit RPC</button>
        ${explorer ? `<a role="menuitem" href="${esc(explorer)}" target="_blank" rel="noreferrer">${ic('globe')}Open block explorer</a>` : ''}
        ${n.custom ? `<button role="menuitem" class="danger" type="button" data-act="net-remove" data-key="${esc(n.key)}">${ic('trash')}Remove network</button>` : ''}
      </div>` : ''}
    </div>`;
  };
  const sec = (title, list) => (list.length ? `<h3 class="nsec">${title}</h3>${list.map(row).join('')}` : '');
  const main = st.networks.filter((n) => !n.testnet && !n.custom && hit(n));
  const custom = st.networks.filter((n) => n.custom && hit(n));
  const test = st.networks.filter((n) => n.testnet && hit(n));
  // on a test network the switch stays on: the network in use is never hidden
  const forced = !!st.network.testnet;
  const showT = showTest || forced || !!q;
  const toggle = `<label class="ntoggle"><span class="grow"><b>Show test networks</b><span class="small muted">${forced ? 'On while the wallet is on a test network' : 'Coins on test networks have no value'}</span></span><input id="net-test" type="checkbox" role="switch" data-change="net-test"${showTest || forced ? ' checked' : ''}${forced ? ' disabled' : ''}><i aria-hidden="true"></i></label>`;
  const none = !main.length && !custom.length && !test.length;
  return `${none ? `<p class="nnone">No network matches “${esc(netSheet.q.trim())}”. Add it as a custom network below.</p>` : ''}
    ${sec('Networks', main)}${sec('Custom networks', custom)}
    ${q ? '' : toggle}
    ${showT ? sec('Test networks', test) : ''}`;
}
const netSheetHtml = () => `<div class="sheet-wrap" id="net-sheet">
  <button class="scrim" type="button" data-act="net-close" aria-label="Close" tabindex="-1"></button>
  <section class="sheet" role="dialog" aria-modal="true" aria-labelledby="net-h">
    <div class="sheet-head"><h2 id="net-h">Select a network</h2><button class="sheet-x" type="button" data-act="net-close" aria-label="Close">${ic('close')}</button></div>
    <label class="nsearch">${ic('search')}<input id="net-q" type="search" placeholder="Search networks" autocomplete="off" spellcheck="false" aria-label="Search networks" value="${esc(netSheet.q)}"></label>
    <div class="sheet-body" id="net-list">${netRows()}</div>
    <div class="sheet-foot"><button class="btn ghost add-net" type="button" data-act="net-add">${ic('plus')}Add a custom network</button></div>
  </section>
</div>`;
const paintNets = () => { const l = document.getElementById('net-list'); if (l && netSheet) l.innerHTML = netRows(); };
function openNets() {
  netSheet = { q: '', menu: null };
  app.insertAdjacentHTML('beforeend', netSheetHtml());
  const on = app.querySelector('#net-list .nrow.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
  const i = document.getElementById('net-q');
  if (i) i.focus();
}
function closeNets() {
  netSheet = null;
  const s = document.getElementById('net-sheet');
  if (s) s.remove();
  const p = app.querySelector('.net-pill');
  if (p) p.focus();
}
const hero = (title, rest) => `<div class="hero on-band"><img class="stacked" src="icons/logo-stacked.svg" alt="OYS BIO CHAIN"><p class="kicker">Wallet</p><h1>${title} <span>${rest}</span></h1></div>`;
const noteHtml = () => (note ? `<div class="note ${note.kind}" role="${note.kind === 'bad' ? 'alert' : 'status'}">${esc(note.text)}</div>` : '');
const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u || ''); } };
const backBtn = (label = 'Back') => `<button class="btn ghost" data-act="go" data-view="home" type="button">${label}</button>`;
const head = (title, sub = '', back = 'home') => `<div class="on-band head"><button class="pill back" data-act="go" data-view="${back}" type="button" aria-label="Back">${ic('back')}</button><div><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div></div>`;
const walletName = (a) => (a.type === 'hd' ? ((st.wallets || []).find((w) => w.id === (a.wallet || 0)) || { name: 'Wallet 1' }).name : 'Imported');
const words = (m) => `<ol class="words">${m.split(' ').map((w) => `<li>${esc(w)}</li>`).join('')}</ol>`;
const avatar = (text, extra = '') => `<span class="av c${tone(text)} ${extra}">${esc(String(text).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || '?')}</span>`;
const empty = (icon, text) => `<div class="empty"><div class="fi">${ic(icon)}</div>${text}</div>`;
const newPasswordFields = (label = 'New password (at least 8 characters)') => `<div><label for="pw">${label}</label><input id="pw" name="password" type="password" autocomplete="new-password" required minlength="8"></div>
      <div><label for="pw2">Repeat the password</label><input id="pw2" name="again" type="password" autocomplete="new-password" required></div>`;
// keystore file: a file picker (read in the change handler "keyfile") or the file's text pasted
const keyfileField = (tabView) => `<label class="file" for="kf"><input id="kf" type="file" accept=".json,application/json,text/plain" data-change="keyfile"><span class="fi">${ic('file')}</span><span class="grow"><b id="kf-name">${esc(view.fileName || 'Choose a file')}</b><span class="small muted" id="kf-info">${esc(view.fileInfo || 'Usually named UTC--…--<address>')}</span></span></label>
      <div class="file-alt"><details class="paste"><summary class="small">Or paste the text of the file</summary><textarea id="kt" name="json" autocomplete="off" spellcheck="false" placeholder="{&quot;version&quot;:3,&quot;crypto&quot;:…}"></textarea></details>${inTab ? '' : `<a class="small" href="popup.html?view=${tabView}" target="_blank" rel="noopener" title="Use this if the popup closes when you pick the file">Open in a tab</a>`}</div>`;

function tokensHtml() {
  if (!pf) return '<div class="skeleton"></div><div class="skeleton"></div>';
  // the coin of the network carries the network's own icon (as in the network picker)
  const native = `<button class="item as-btn" data-act="send-asset" data-asset="" type="button">${st.network.oysbio ? '<img class="av coin" src="icons/coin.svg" alt="">' : netIcon(st.network)}<span class="grow"><span>${esc(st.network.symbol)}</span><span class="small muted">${esc(st.network.name)}</span></span><span class="amount">${esc(units(pf.balance))}${valueLine(pf.balance, 18, null)}</span></button>`;
  // A token's own picture (on-chain contractURI, as the explorer reports it) when it has one, else its letters.
  const rows = pf.tokens.map((t) => `<button class="item as-btn" data-act="send-asset" data-asset="${esc(t.address)}" type="button">${t.logo ? `<img class="av coin" src="${esc(t.logo)}" alt="">` : avatar(t.symbol)}<span class="grow"><span>${esc(t.symbol)}</span><span class="small muted">${esc(t.name)}</span></span><span class="amount">${esc(units(t.balance, t.decimals))}${valueLine(t.balance, t.decimals, t.address)}</span></button>`).join('');
  return `${native}${rows}<div class="list-foot">${pf.explorerOk ? '' : '<span class="small muted">The explorer is not reachable: showing saved tokens only. </span>'}<button class="link" data-act="go" data-view="addToken" type="button">+ Add a token</button>${px && !st.network.testnet ? `<span class="small muted src">Prices: ${esc(px.source || 'market')}${px.stale ? ', may be out of date' : ''}</span>` : ''}</div>`;
}
function nftsHtml() {
  if (!pf) return '<div class="skeleton tall"></div>';
  if (!pf.nfts.length) return empty('image', 'NFTs you receive on this network appear here.');
  loadMedia(pf.nfts);
  return `<div class="grid">${pf.nfts.map((x, i) => `<button class="nft c${tone(x.token)}" data-act="nft" data-index="${i}" type="button">${nftArt(x)}<span class="nft-meta"><b>${esc((media.get(mediaKey(x)) || {}).name || x.name)}</b><span>#${esc(x.tokenId.length > 10 ? x.tokenId.slice(0, 8) + '…' : x.tokenId)}${x.kind === 'ERC-1155' && x.amount !== '1' ? ` · ×${esc(x.amount)}` : ''}</span></span></button>`).join('')}</div>`;
}
function activityHtml() {
  const me = st.accounts[st.selected].address;
  if (feed === null) return '<div class="skeleton"></div><div class="skeleton"></div>';
  const rows = feed.rows;
  if (!rows) {
    if (!st.activity.length) return empty('clock', feed.local ? `What you send from this wallet on ${esc(st.network.name)} appears here.` : 'The explorer is not reachable right now.');
    return st.activity.map((t) => `<a class="item" ${st.network.explorer ? `href="${esc(st.network.explorer)}/tx/${esc(t.hash)}" target="_blank" rel="noreferrer"` : ''}><span class="fi">${ic('send')}</span><span class="grow"><span>${t.data ? 'Contract call' : 'Sent'}</span><span class="small muted">${t.to ? 'to ' + esc(short(t.to)) : ''} · ${esc(ago(t.at))}</span></span><span class="amount">-${esc(units(t.value))}</span></a>`).join('');
  }
  if (!rows.length) return empty('clock', 'Your transactions appear here.');
  return rows.map((t) => {
    const out = same(t.from, me);
    const other = out ? t.to : t.from;
    let title, amount;
    if (t.kind === 'token') {
      title = t.nft ? `${out ? 'Sent' : 'Received'} NFT` : out ? `Sent ${esc(t.symbol)}` : `Received ${esc(t.symbol)}`;
      amount = t.nft ? `#${esc(String(t.tokenId).slice(0, 8))}` : `${out ? '-' : '+'}${esc(units(t.value, t.decimals))} ${esc(t.symbol)}`;
    } else {
      title = t.created ? 'Contract created' : t.method ? esc(t.method) : out ? 'Sent' : 'Received';
      amount = BigInt(t.value) === 0n ? '' : `${out ? '-' : '+'}${esc(units(t.value))} ${esc(st.network.symbol)}`;
    }
    return `<a class="item" href="${esc(st.network.explorer)}/tx/${esc(t.hash)}" target="_blank" rel="noreferrer"><span class="fi ${t.ok ? (out ? '' : 'in') : 'failed'}">${ic(t.kind === 'tx' && t.method ? 'code' : out ? 'send' : 'receive')}</span><span class="grow"><span>${title}${t.ok ? '' : ' · failed'}</span><span class="small muted">${other ? (out ? 'to ' : 'from ') + esc(short(other)) + ' · ' : ''}${esc(ago(t.at))}</span></span><span class="amount ${out ? '' : 'plus'}">${amount}</span></a>`;
  }).join('');
}
const listHtml = () => (tab === 'nfts' && st.network.oysbio ? nftsHtml() : tab === 'activity' ? activityHtml() : tokensHtml());

function assetOptions(selected) {
  const opts = [`<option value=""${!selected ? ' selected' : ''}>${esc(st.network.symbol)}${pf ? ` · ${esc(units(pf.balance))}` : ''}</option>`];
  for (const t of (pf && pf.tokens) || []) opts.push(`<option value="${esc(t.address)}"${same(selected, t.address) ? ' selected' : ''}>${esc(t.symbol)} · ${esc(units(t.balance, t.decimals))}</option>`);
  return opts.join('');
}

const screens = {
  welcome: () => `<div class="pad">
    ${hero('Your OYS, tokens and NFTs.', 'The keys stay in this browser.')}
    <ul class="facts">
      <li>${ic('shield')}<div><b>Only you hold the keys</b><span>Encrypted with your password, stored in this browser only.</span></div></li>
      <li>${ic('bolt')}<div><b>Final in seconds</b><span>A new block every 3 seconds.</span></div></li>
      <li>${ic('link')}<div><b>Connect to apps</b><span>Nothing moves without your approval.</span></div></li>
    </ul>
    ${noteHtml()}
    <div class="spacer"></div>
    <button class="btn" data-act="go" data-view="create" type="button">Create a new wallet</button>
    <button class="btn ghost" data-act="go" data-view="restore" type="button">I already have a wallet</button>
    <p class="small muted center consent">To show balances and history, the wallet sends your public addresses to the OysBio Chain RPC and explorer servers. Keys and passwords never leave this browser. <a href="https://oys.bio/wallet-privacy.html" target="_blank" rel="noreferrer">Privacy policy</a></p>
  </div>`,

  create: () => `${top(false)}<form class="pad" data-form="create">
    <div class="on-band head"><div><h1>Set a password</h1><p class="muted">It unlocks the wallet on this computer.</p></div></div>
    <div class="card field-group">
      <div><label for="pw">Password (at least 8 characters)</label><input id="pw" name="password" type="password" autocomplete="new-password" required minlength="8"></div>
      <div><label for="pw2">Repeat the password</label><input id="pw2" name="again" type="password" autocomplete="new-password" required></div>
      <p class="small muted">The password cannot be recovered. If you forget it, you restore the wallet with your recovery phrase.</p>
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="welcome" type="button">Back</button><button class="btn" type="submit">Create wallet</button></div>
  </form>`,

  // first run with a wallet the user already has: recovery phrase, private key or keystore file
  restore: () => `${top(false)}<div class="pad">
    ${head('Use a wallet you have', 'Choose what you have. More can be added later.', 'welcome')}
    <button class="card nav-row" data-act="go" data-view="import" type="button"><span class="fi">${ic('words')}</span><span class="grow"><b>Recovery phrase</b><span class="small muted">12 or 24 words</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="startKey" type="button"><span class="fi">${ic('key')}</span><span class="grow"><b>Private key</b><span class="small muted">64 hexadecimal characters</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="startJson" type="button"><span class="fi">${ic('file')}</span><span class="grow"><b>Keystore file (JSON)</b><span class="small muted">The encrypted file from geth, MyEtherWallet and others</span></span>${ic('next')}</button>
    <p class="small muted">With a private key or a keystore file you get that one account. Keep your own copy of it: no recovery phrase covers it.</p>
    ${noteHtml()}
    <div class="spacer"></div>
  </div>`,

  import: () => `${top(false)}<form class="pad" data-form="import">
    ${head('Restore with a recovery phrase', 'Enter your 12 or 24 words, separated by spaces.', 'restore')}
    <div class="card field-group">
      <div><label for="ph">Recovery phrase</label><textarea id="ph" name="mnemonic" autocomplete="off" spellcheck="false" required></textarea></div>
      ${newPasswordFields()}
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="restore" type="button">Back</button><button class="btn" type="submit">Restore wallet</button></div>
  </form>`,

  startKey: () => `${top(false)}<form class="pad" data-form="start-key">
    ${head('Start with a private key', 'One account, with a password you set now.', 'restore')}
    <div class="card field-group">
      <div><label for="sk">Private key</label><input id="sk" name="key" type="password" autocomplete="off" spellcheck="false" placeholder="64 hexadecimal characters" required></div>
      ${newPasswordFields()}
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="restore" type="button">Back</button><button class="btn" type="submit">Open wallet</button></div>
  </form>`,

  startJson: () => `${top(false)}<form class="pad" data-form="start-json">
    ${head('Start with a keystore file', 'One account, with a password you set now.', 'restore')}
    <div class="card field-group">
      ${keyfileField('startJson')}
      <div><label for="kp">Password of the file</label><input id="kp" name="filePassword" type="password" autocomplete="off" required></div>
      ${newPasswordFields('New password for this wallet (at least 8 characters)')}
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="restore" type="button">Back</button><button class="btn" type="submit">Open wallet</button></div>
  </form>`,

  backup: () => `${top(false)}<div class="pad">
    <div class="on-band head"><div><h1>Write down these 12 words</h1><p class="muted">They are the only way to restore ${view.wallet ? esc(view.wallet) : 'your wallet'}.</p></div></div>
    <div class="card">${words(view.mnemonic)}</div>
    <div class="note warn">Anyone who has these words can take your coins. Write them on paper. Do not photograph them or store them online. OysBio will never ask for them.</div>
    <div class="spacer"></div>
    <button class="btn" data-act="backup-done" type="button">I wrote the words down</button>
  </div>`,

  unlock: () => `<form class="pad" data-form="unlock">
    ${hero('Welcome back.', 'Enter your password to unlock.')}
    <div class="card field-group">
      <div><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus></div>
      <button class="btn" type="submit">Unlock</button>
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <p class="small muted center">Forgot the password? <button class="link" data-act="go" data-view="reset" type="button">Erase this wallet</button> and restore it with your recovery phrase.</p>
  </form>`,

  reset: () => `${top(false)}<form class="pad" data-form="reset">
    <div class="on-band head"><div><h1>Erase this wallet</h1><p class="muted">This cannot be undone.</p></div></div>
    <div class="note bad">Every account is removed from this browser. Without your recovery phrase (and the private keys of imported accounts) the coins are lost for good.</div>
    <div class="card"><label for="cf">Type RESET to confirm</label><input id="cf" name="confirm" autocomplete="off" required></div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="home" type="button">Cancel</button><button class="btn danger" type="submit">Erase wallet</button></div>
  </form>`,

  home: () => {
    const a = st.accounts[st.selected];
    return `${top(true)}<div class="pad">
      <div class="wallet-card"><div class="glass"><img class="rings" src="icons/rings-line.svg" alt="">
        <button class="acct" data-act="go" data-view="accounts" type="button">${avatar(a.address.slice(2, 5), 'tiny')}${(st.wallets || []).length > 1 && a.type === 'hd' ? `<span class="acct-wallet">${esc(walletName(a))}</span>` : ''}${esc(a.name)}${ic('down')}</button>
        <div class="balance"><span id="bal">${pf ? esc(units(pf.balance, 18, 4)) : '…'}</span><small>${esc(st.network.symbol)}</small></div>
        <div id="fiat-slot">${fiatTotalHtml()}</div>
        <button class="addr" data-act="copy" data-text="${esc(a.address)}" type="button" title="Copy address">${esc(short(a.address))}${ic('copy')}</button>
        ${st.network.testnet ? '<div><span class="tag band">Testnet coins have no value</span></div>' : ''}
      </div></div>
      <div class="actions">
        <button class="action" data-act="send-asset" data-asset="" type="button"><span class="fi">${ic('send')}</span>Send</button>
        <button class="action" data-act="go" data-view="receive" type="button"><span class="fi">${ic('receive')}</span>Receive</button>
        <button class="action" data-act="go" data-view="swap" type="button"><span class="fi">${ic('swap')}</span>Swap</button>
        <button class="action" data-act="go" data-view="bridge" type="button"><span class="fi">${ic('bridge')}</span>Bridge</button>
      </div>
      ${noteHtml()}
      <div class="tabs" role="tablist">
        ${[['tokens', 'Tokens'], ...(st.network.oysbio ? [['nfts', 'NFTs']] : []), ['activity', 'Activity']].map(([k, l]) => `<button role="tab" aria-selected="${tab === k}" data-act="tab" data-tab="${k}" type="button">${l}${k === 'nfts' && pf && pf.nfts.length ? ` <span class="count">${pf.nfts.length}</span>` : ''}</button>`).join('')}
      </div>
      <div class="card list" id="list">${listHtml()}</div>
      <div class="spacer"></div>
      <div class="foot"><button class="link" data-act="go" data-view="accounts" type="button">Accounts</button><button class="link" data-act="go" data-view="settings" type="button">Settings</button>${st.network.explorer ? `<a href="${esc(st.network.explorer)}/address/${esc(a.address)}" target="_blank" rel="noreferrer">Explorer</a>` : ''}</div>
    </div>`;
  },

  receive: () => {
    const a = st.accounts[st.selected];
    return `${top(true)}<div class="pad">
      ${head('Receive', `Your address on ${esc(st.network.name)}`)}
      <div class="card center qr-card">${qrSvg(a.address)}<div class="mono big">${esc(a.address)}</div><p class="small muted">Scan to send to this address on ${esc(st.network.name)}.</p></div>
      <button class="btn" data-act="copy" data-text="${esc(a.address)}" type="button">Copy address</button>
      <div class="note ok">This address receives ${esc(st.network.symbol)} and tokens on ${esc(st.network.name)}. The same address works on every EVM network, but what is sent on one network shows only on that network.</div>
      ${noteHtml()}
      <div class="spacer"></div>${backBtn()}
    </div>`;
  },

  send: () => `${top(true)}<form class="pad" data-form="send">
    ${head('Send', esc(st.network.name))}
    <div class="card field-group">
      <div><label for="as">Asset</label><select id="as" name="asset" data-change="asset">${assetOptions(view.asset)}</select></div>
      <div><label for="to">To (0x address)</label><input id="to" name="to" autocomplete="off" spellcheck="false" required value="${esc(view.to || '')}"></div>
      <div><label for="am">Amount</label><input id="am" name="amount" inputmode="decimal" autocomplete="off" required value="${esc(view.amount || '')}">
        <div class="chips" role="group" aria-label="Amount as a share of your balance">${[25, 50, 75].map((p) => `<button class="chip" data-act="pct" data-pct="${p}" type="button">${p}%</button>`).join('')}<button class="chip" data-act="pct" data-pct="100" type="button">Max</button></div>
        <p class="small muted am-hint" id="am-hint" aria-live="polite">${esc(view.hint || '')}</p></div>
    </div>
    ${view.quote ? `<dl class="card kv"><dt>Fee, at most</dt><dd>${esc(feeText(view.quote.maxFee))} ${esc(st.network.symbol)}</dd><dt>${esc(st.network.symbol)} balance</dt><dd>${esc(trim(view.quote.balance))}</dd></dl>${view.quote.enough ? '' : `<div class="note bad">Not enough ${esc(st.network.symbol)} for the amount plus the fee.</div>`}` : ''}
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row">${backBtn('Cancel')}<button class="btn" type="submit"${busy ? ' disabled' : ''}>${view.quote ? 'Send now' : 'Review'}</button></div>
  </form>`,

  // the private bridge: what it does and where it goes, read from the explorer; the private balance opens in the app
  // the bridge between other chains, inside the wallet: compare the routers, review, confirm (core/bridge.js)
  bridge: () => {
    if (st.network.testnet) return screens.bridgePool();
    const b = view.binfo;
    const mode = view.mode || 'standard';
    const aOf = (id) => (b && b.assets ? b.assets.find((a) => a.id === id) : null);
    const from = aOf(view.from);
    const to = aOf(view.to);
    const me = st.accounts[st.selected].address;
    const toWallet = !!to && to.evm && mode === 'standard' && !view.toEdit;
    const bal = view.bal && view.bal.for === view.from ? view.bal : null;
    const routes = view.routes && view.routesFor === brKey() ? view.routes : null;
    const opt = (list, sel) => list.map((a) => `<option value="${esc(a.id)}"${a.id === sel ? ' selected' : ''}>${esc(a.chain)} · ${esc(a.symbol)}</option>`).join('');
    const jobs = view.bjobs || [];
    return `${top(true)}<form class="pad" data-form="bridge">
      ${head('Bridge', 'Between chains, from this wallet')}
      <div class="tabs br-tabs" role="tablist"><button type="button" role="tab" data-act="bmode" data-mode="standard" aria-selected="${mode === 'standard'}">Bridge</button><button type="button" role="tab" data-act="bmode" data-mode="private" aria-selected="${mode === 'private'}">Private</button></div>
      ${!b ? '<div class="card"><div class="skeleton"></div><div class="skeleton"></div></div>' : !b.enabled ? `<div class="note warn">${esc(b.reason)}</div>` : `
      <div class="card field-group">
        <div class="swap-row"><div><label for="bf">From</label><select id="bf" name="from" data-change="bridge">${opt(b.assets.filter((a) => a.chainId), view.from)}</select></div>
          <div><label for="am">Amount</label><input id="am" name="amount" inputmode="decimal" autocomplete="off" required value="${esc(view.amount || '')}"></div></div>
        <p class="small muted am-hint" id="br-bal">${brBalHtml(bal)}</p>
        <div><label for="bt">To</label><select id="bt" name="to" data-change="bridge">${opt(b.assets, view.to)}</select></div>
        ${toWallet ? `<p class="small br-to" id="br-to">To this wallet on ${esc(to.chain)} <span class="mono">${esc(short(me))}</span> <button class="link" data-act="bto" type="button">Change</button></p><input type="hidden" name="recipient" value="">`
          : `<div><label for="br">To, on ${esc(to ? to.chain : '')}${to && to.evm ? ' <button class="link" data-act="bmine" type="button">Use this wallet</button>' : ''}</label><input id="br" name="recipient" autocomplete="off" spellcheck="false" placeholder="${esc((to && to.addressHint) || 'Address')}" value="${esc(view.recipient || '')}" required></div>`}
      </div>
      ${mode === 'private' ? '<p class="small muted">Private: NEAR Intents confidential swap. Your payment and the payout are not matched on the chains; use a receiving address with no history with this wallet.</p>' : ''}
      <div id="br-routes">${routes ? brRoutesHtml(routes, to) : ''}</div>`}
      ${noteHtml()}
      <div id="br-jobs">${brJobsHtml(jobs)}</div>
      <div class="spacer"></div>
      <div class="row">${backBtn('Cancel')}<button class="btn" type="submit" id="br-go"${busy || !b || !b.enabled ? ' disabled' : ''}>${routes ? 'Review' : 'Compare routes'}</button></div>
    </form>`;
  },

  bridgeReview: () => {
    const p = view.plan;
    const fee = view.fee || {};
    const pct = p.costPct != null ? ` (${(p.costPct * 100).toFixed(2)}%)` : '';
    return `${top(true)}<div class="pad">
      ${head('Review', `${esc(p.fromChain)} → ${esc(p.toChain)}`, 'bridge')}
      <dl class="card kv" id="br-review">
        <dt>You send</dt><dd>${esc(units(p.amount, p.fromDecimals, 8))} ${esc(p.fromSymbol)}<br><span class="small muted">on ${esc(p.fromChain)}</span></dd>
        <dt>They receive</dt><dd>about ${esc(units(p.amountOut, p.toDecimals, 8))} ${esc(p.toSymbol)}<br><span class="small muted">at least ${esc(units(p.minOut, p.toDecimals, 8))}, on ${esc(p.toChain)}</span></dd>
        <dt>To</dt><dd class="mono">${esc(p.recipient)}</dd>
        <dt>Route</dt><dd>${esc(BR_NAMES[p.router] || p.router)}${p.mode === 'private' ? ', confidential' : ''}</dd>
        <dt>Cost</dt><dd>${p.totalUsd != null ? esc(brUsd(p.totalUsd)) : ''}${esc(pct)}<br><span class="small muted">includes OysBio's 2%</span></dd>
        <dt>Time</dt><dd>${esc(brTime(p.timeSec))}</dd>
        <dt>Network fee</dt><dd>${fee.short ? `<span class="small bad">Not enough ${esc(fee.symbol)} on ${esc(p.fromChain)} for this amount and its network fee.</span>` : fee.error ? `<span class="small">${esc(fee.error)}</span>` : fee.maxFee ? `at most ${esc(feeText(fee.maxFee))} ${esc(fee.symbol)}${fee.ofApprove ? ' for the approval, then the bridge' : ''}${fee.enough === false ? '<br><span class="small bad">not enough ' + esc(fee.symbol) + ' on ' + esc(p.fromChain) + '</span>' : ''}` : '—'}</dd>
      </dl>
      ${p.approve ? `<p class="small muted">Two steps, both signed by this wallet: an approval of exactly ${esc(units(p.amount, p.fromDecimals, 8))} ${esc(p.fromSymbol)}, then the bridge.</p>` : ''}
      ${p.kind === 'deposit' ? `<p class="small muted">Pays NEAR Intents' deposit address <span class="mono">${esc(short(p.depositAddress))}</span>, checked against NEAR Intents' own signature. If it cannot be completed, everything goes back to this wallet.</p>` : '<p class="small muted">The transaction goes to the router\'s own contract, checked by this wallet before signing. If it cannot be completed, the router pays it back to this wallet.</p>'}
      ${noteHtml()}
      <div class="spacer"></div>
      <div class="row"><button class="btn ghost" data-act="go" data-view="bridge" type="button">Back</button><button class="btn" data-act="bconfirm" type="button"${busy || fee.short || fee.enough === false ? ' disabled' : ''}>${busy ? 'Sending…' : 'Confirm'}</button></div>
    </div>`;
  },

  // the testnet: the private pool of the app (read only here)
  bridgePool: () => {
    const p = view.pinfo;
    const url = p ? p.url : `${(st.network.dex && st.network.dex.app) || 'https://app.oys.bio'}/private`;
    const fee = p && p.feeBps != null ? `${(p.feeBps / 100).toFixed(p.feeBps % 100 ? 2 : 0)}%` : '—';
    return `${top(true)}<div class="pad">
      ${head('Private bridge', esc(st.network.name))}
      <div class="card nav-row static"><span class="fi">${ic('shield')}</span><span class="grow"><b>Send without a trail</b><span class="small muted">One private balance, a relayer and one-time addresses: on the chain the payment does not lead back to this wallet.</span></span></div>
      ${p && p.mode === 'xchain' ? `<dl class="card kv" id="private-info">
        <dt>Status</dt><dd><span class="tag lime">Open</span></dd>
        <dt>Between</dt><dd>${esc(p.to.join(' · '))}</dd>
        <dt>Route</dt><dd>${esc(p.router)}, confidential<br><span class="small muted">solvers deliver from their own funds</span></dd>
        <dt>Fee</dt><dd>${esc(fee)} to the OysBio vault<br><span class="small muted">plus the network fee there</span></dd>
        <dt>OysBio Chain</dt><dd>in and out: soon</dd>
      </dl>` : p ? `<dl class="card kv" id="private-info">
        <dt>Status</dt><dd>${p.enabled ? '<span class="tag lime">Open</span>' : '<span class="tag">Not open yet</span>'}</dd>
        <dt>In</dt><dd>${p.into ? `from ${esc(p.into)}, over the OysBio bridge` : '—'}</dd>
        <dt>Out to</dt><dd>${p.to.length ? esc(p.to.join(' · ')) : '—'}${p.router ? `<br><span class="small muted">beyond ${esc(p.into)} through ${esc(p.router)}</span>` : ''}</dd>
        <dt>Fee</dt><dd>${esc(fee)} to the OysBio vault${p.router ? '<br><span class="small muted">plus the router fee beyond ' + esc(p.into) + '</span>' : ''}</dd>
        <dt>Gas</dt><dd>paid by the relayer</dd>
      </dl>` : '<div class="card"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>'}
      ${p && p.reason ? `<div class="note warn">${esc(p.reason)}</div>` : ''}
      <p class="small muted">${p && p.mode === 'xchain' ? 'It opens in the OysBio app: you pay a one-time deposit address from any wallet or exchange, and the payout on the other chain is not matched to it.' : 'It opens in the OysBio app: one signature from this wallet unlocks your private balance, and the proofs are made on this computer.'}</p>
      ${noteHtml()}
      <div class="spacer"></div>
      <div class="row">${backBtn()}<a class="btn${p && p.enabled ? '' : ' ghost'}" id="private-open" href="${esc(url)}" target="_blank" rel="noreferrer">Open private bridge</a></div>
    </div>`;
  },

  // every network: its chain id and RPC; change an RPC, remove an added network, add one
  networks: () => `${top(true)}<div class="pad">
    ${head('Networks', 'Each one reached through its RPC', 'settings')}
    <div class="card list net-list">${st.networks.map((n) => `<div class="item"><span class="grow"><span>${esc(n.name)}${n.key === st.network.key ? ' <span class="tag lime">In use</span>' : ''}</span><span class="small muted mono">${esc(n.id)} · ${esc(hostOf(n.rpc))}${n.rpcCustom ? ' (yours)' : ''}</span></span><button class="link" data-act="net-edit" data-key="${esc(n.key)}" type="button">RPC</button>${n.custom ? `<button class="link danger" data-act="net-remove" data-key="${esc(n.key)}" type="button">Remove</button>` : ''}</div>`).join('')}</div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="settings" type="button">Back</button><button class="btn" data-act="go" data-view="network" type="button">Add a network</button></div>
  </div>`,

  // add an EVM network, or (with view.key) change the RPC of one
  network: () => {
    const n = view.key ? st.networks.find((x) => x.key === view.key) : null;
    const d = view.draft || {};
    return `${top(true)}<form class="pad" data-form="network">
      ${head(n ? `RPC of ${esc(n.name)}` : 'Add a network', n ? `Chain ${esc(n.id)}` : 'Any EVM network', 'networks')}
      <div class="card field-group">
        ${n ? '' : `<div><label for="nn">Network name</label><input id="nn" name="name" autocomplete="off" required maxlength="32" value="${esc(d.name || '')}"></div>`}
        <div><label for="nr">RPC address</label><input id="nr" name="rpc" autocomplete="off" spellcheck="false" placeholder="https://…" ${n ? '' : 'required'} value="${esc(d.rpc != null ? d.rpc : n ? n.rpc : '')}"></div>
        ${n ? '' : `<div class="two"><div><label for="nc">Chain ID</label><input id="nc" name="chainId" inputmode="numeric" autocomplete="off" required value="${esc(d.chainId || '')}"></div><div><label for="ns">Coin symbol</label><input id="ns" name="symbol" autocomplete="off" required maxlength="8" value="${esc(d.symbol || '')}"></div></div>
        <div><label for="ne">Block explorer (optional)</label><input id="ne" name="explorer" autocomplete="off" spellcheck="false" placeholder="https://…" value="${esc(d.explorer || '')}"></div>`}
      </div>
      <p class="small muted">${n ? (n.rpcDefault ? `Leave it empty to go back to the built-in RPC (${esc(hostOf(n.rpcDefault))}).` : 'The new RPC must answer for the same chain.') : 'The wallet checks the chain ID with the RPC first. The RPC sees your address: add only RPCs you trust.'}</p>
      ${noteHtml()}
      <div class="spacer"></div>
      <div class="row"><button class="btn ghost" data-act="go" data-view="networks" type="button">Cancel</button><button class="btn" type="submit"${busy ? ' disabled' : ''}>${n ? 'Save RPC' : 'Add network'}</button></div>
    </form>`;
  },

  // OysBio DeFi swap: choose, review (the router's own quote), then sign
  swap: () => {
    const d = view.dex;
    const q = view.q;
    const sym = (a) => (!a ? st.network.symbol : ((d && d.tokens.find((t) => same(t.address, a))) || {}).symbol || short(a));
    const held = (a) => {
      if (!pf) return '';
      if (!a) return ` · ${units(pf.balance, 18, 4)}`;
      const t = pf.tokens.find((x) => same(x.address, a));
      return t ? ` · ${units(t.balance, t.decimals, 4)}` : '';
    };
    const opts = (sel) => (d && d.tokens ? d.tokens : []).map((t) => {
      const v = t.address === 'native' ? '' : t.address;
      return `<option value="${esc(v)}"${same(sel || '', v) ? ' selected' : ''}>${esc(t.symbol)}${t.listed ? '' : ' (not listed)'}${esc(held(v))}</option>`;
    }).join('');
    const appUrl = (st.network.dex && st.network.dex.app) || 'https://app.oys.bio';
    const route = q ? (q.kind === 'swap' ? q.path.map((a, i) => (i === 0 ? q.fromSymbol : i === q.path.length - 1 ? q.toSymbol : st.network.symbol)).join(' → ') : q.kind === 'wrap' ? 'Wrap, 1 to 1' : 'Unwrap, 1 to 1') : '';
    const impactText = q ? (q.impact < 0.0001 ? '< 0.01%' : `${(q.impact * 100).toFixed(2)}%`) : '';
    const fee = q && q.kind === 'swap' ? (q.hops > 1 ? `${(0.3 * q.hops).toFixed(2)}% (${q.hops} pools)` : `0.30%${q.protocolFee === 'on' ? ' (0.05% to Treasury)' : ''}`) : 'none';
    return `${top(true)}<form class="pad" data-form="swap">
      ${head('Swap', `${esc((d && d.name) || 'OysBio DeFi')} · ${esc(st.network.name)}`)}
      ${!d ? '<div class="skeleton"></div><div class="skeleton"></div>' : !d.enabled ? `<div class="note">${esc(d.reason)}</div>` : `
      <div class="card field-group">
        <div class="swap-row"><div><label for="sf">You pay</label><select id="sf" name="from" data-change="swap">${opts(view.from)}</select></div>
          <div><label for="am">Amount</label><input id="am" name="amount" inputmode="decimal" autocomplete="off" required value="${esc(view.amount || '')}"></div></div>
        <div class="chips" role="group" aria-label="Amount as a share of your balance">${[25, 50, 75].map((p) => `<button class="chip" data-act="pct" data-pct="${p}" type="button">${p}%</button>`).join('')}<button class="chip" data-act="pct" data-pct="100" type="button">Max</button></div>
        <p class="small muted am-hint" id="am-hint" aria-live="polite">${esc(view.hint || '')}</p>
        <div><label for="stt">You get</label><select id="stt" name="to" data-change="swap">${opts(view.to)}</select></div>
      </div>
      ${q ? `<dl class="card kv" id="swap-quote"><dt>You get</dt><dd>${q.kind === 'swap' ? 'about ' : ''}${esc(units(q.amountOut, q.toDecimals))} ${esc(q.toSymbol)}${q.kind === 'swap' ? `<br><span class="small muted">at least ${esc(units(q.minOut, q.toDecimals))}</span>` : ''}</dd><dt>Route</dt><dd>${esc(route)}</dd><dt>Price impact</dt><dd>${esc(impactText)}</dd><dt>Pool fee</dt><dd>${esc(fee)}</dd></dl>
        ${q.needsApproval ? `<p class="small muted">Your wallet first allows the router to use exactly ${esc(units(q.amountIn, q.fromDecimals))} ${esc(q.fromSymbol)}, then swaps: two confirmations.</p>` : ''}
        ${q.warnings.map((w) => `<div class="note warn">${esc(w)} is not on the OysBio list. Anyone can create a token with any name: check its address first.</div>`).join('')}
        ${q.impact > 0.05 ? `<div class="note ${q.impact > 0.15 ? 'bad' : 'warn'}">This amount moves the price by ${esc(impactText)}.${q.impact > 0.15 ? ' Above 15% the wallet does not send it.' : ''}</div>` : ''}` : ''}`}
      ${noteHtml()}
      ${q ? '' : `<p class="small muted center"><a href="${esc(appUrl)}/trade" target="_blank" rel="noreferrer">Open OysBio DeFi</a> for charts, pools and the NFT market.</p>`}
      <div class="spacer"></div>
      <div class="row">${backBtn('Cancel')}<button class="btn" type="submit"${busy || !d || !d.enabled || (q && q.impact > 0.15) ? ' disabled' : ''}>${q ? (q.kind === 'swap' ? (q.needsApproval ? 'Approve and swap' : 'Swap now') : q.kind === 'wrap' ? 'Wrap now' : 'Unwrap now') : 'Review'}</button></div>
    </form>`;
  },

  addToken: () => `${top(true)}<form class="pad" data-form="add-token">
    ${head('Add a token', 'Tokens you hold are found automatically. Add one by hand if it is missing.')}
    <div class="card field-group">
      <div><label for="ta">Token contract address</label><input id="ta" name="address" autocomplete="off" spellcheck="false" placeholder="0x…" required></div>
      <p class="small muted">Anyone can create a token with any name. Check the address on the explorer before you trust it.</p>
    </div>
    ${pf && pf.tokens.some((t) => t.custom) ? `<div class="card list"><h2>Added by you</h2>${pf.tokens.filter((t) => t.custom).map((t) => `<div class="item">${avatar(t.symbol)}<span class="grow"><span>${esc(t.symbol)}</span><span class="small muted mono">${esc(short(t.address))}</span></span><button class="link" data-act="remove-token" data-address="${esc(t.address)}" type="button">Remove</button></div>`).join('')}</div>` : ''}
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row">${backBtn('Cancel')}<button class="btn" type="submit">Add token</button></div>
  </form>`,

  nft: () => {
    const x = view.nft;
    const m = media.get(mediaKey(x)) || {};
    const multi = x.kind === 'ERC-1155';
    const link = m.imageUrl || m.metadataUrl;
    return `${top(true)}<form class="pad" data-form="send-nft">
      ${head(esc(m.name || x.name), `#${esc(x.tokenId.length > 24 ? x.tokenId.slice(0, 20) + '…' : x.tokenId)}`)}
      <div class="card nft-big c${tone(x.token)}">${nftArt(x, 'nft-big-art')}</div>
      ${m.description ? `<p class="small muted nft-desc">${esc(m.description)}</p>` : ''}
      <dl class="card kv"><dt>Collection</dt><dd>${esc(x.name)}</dd><dt>Token ID</dt><dd class="mono">${esc(x.tokenId)}</dd><dt>Standard</dt><dd>${esc(x.kind)}${multi ? ` · you hold ${esc(x.amount)}` : ''}</dd><dt>Contract</dt><dd><a href="${esc(st.network.explorer)}/address/${esc(x.token)}" target="_blank" rel="noreferrer" class="mono">${esc(short(x.token))}</a></dd>${link ? `<dt>Media</dt><dd><a href="${esc(link)}" target="_blank" rel="noreferrer">Open in a new tab</a></dd>` : ''}</dl>
      <div class="card field-group">
        <div><label for="to">Send to (0x address)</label><input id="to" name="to" autocomplete="off" spellcheck="false" required value="${esc(view.to || '')}"></div>
        ${multi ? `<div><label for="am">How many (you hold ${esc(x.amount)})</label><div class="with-chip"><input id="am" name="amount" inputmode="numeric" autocomplete="off" required value="${esc(view.amount || '1')}"><button class="chip" data-act="pct" data-pct="100" type="button">Max</button></div></div>` : ''}
        ${view.quote ? `<p class="small muted">Fee, at most ${esc(feeText(view.quote.maxFee))} ${esc(st.network.symbol)}</p>` : ''}
      </div>
      ${noteHtml()}
      <div class="spacer"></div>
      <div class="row">${backBtn()}<button class="btn" type="submit"${busy ? ' disabled' : ''}>${view.quote ? (multi ? 'Send items' : 'Send NFT') : 'Review'}</button></div>
    </form>`;
  },

  // every wallet (recovery phrase) with its accounts, then the imported keys
  accounts: () => {
    const row = ([a, i]) => `<div class="item">${avatar(a.address.slice(2, 5))}<span class="grow"><span>${esc(a.name)}</span><span class="small muted mono">${esc(short(a.address))}</span></span>${i === st.selected ? '<span class="tag lime">Active</span>' : `<button class="link" data-act="select" data-index="${i}" type="button">Use</button>`}</div>`;
    const group = (title, sub, rows, add = '') => `<section class="card list group"><div class="group-head"><span class="grow"><b>${title}</b><span class="small muted">${sub}</span></span>${add}</div>${rows}</section>`;
    const all = st.accounts.map((a, i) => [a, i]);
    const keys = all.filter(([a]) => a.type === 'key');
    const n = st.wallets.length;
    return `${top(true)}<div class="pad">
      ${head('Accounts', [n ? `${n} wallet${n === 1 ? '' : 's'}` : '', keys.length ? `${keys.length} imported account${keys.length === 1 ? '' : 's'}` : '', 'one password'].filter(Boolean).join(', '))}
      ${noteHtml()}
      ${st.wallets.map((w) => group(esc(w.name), 'Recovery phrase', all.filter(([a]) => a.type === 'hd' && (a.wallet || 0) === w.id).map(row).join(''), `<button class="link" data-act="add-account" data-wallet="${w.id}" type="button">+ Account</button>`)).join('')}
      ${keys.length ? group('Imported', 'Private key or keystore file', keys.map(row).join('')) : ''}
      <div class="spacer"></div>
      <div class="row"><button class="btn" data-act="go" data-view="addWallet" type="button">Add a wallet or import</button></div>
    </div>`;
  },

  addWallet: () => `${top(true)}<div class="pad">
    ${head('Add a wallet', 'A new wallet, or one you already have elsewhere.', 'accounts')}
    <button class="card nav-row" data-act="new-wallet" type="button"><span class="fi">${ic('wallet')}</span><span class="grow"><b>Create a new wallet</b><span class="small muted">A new recovery phrase with its own accounts</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="importPhrase" type="button"><span class="fi">${ic('words')}</span><span class="grow"><b>Import a recovery phrase</b><span class="small muted">12 or 24 words of another wallet</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="importKey" type="button"><span class="fi">${ic('key')}</span><span class="grow"><b>Import a private key</b><span class="small muted">64 hexadecimal characters</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="importJson" type="button"><span class="fi">${ic('file')}</span><span class="grow"><b>Import a keystore file (JSON)</b><span class="small muted">The encrypted file from geth, MyEtherWallet and others</span></span>${ic('next')}</button>
    <p class="small muted">An imported private key or keystore file is not covered by any recovery phrase: keep your own copy.</p>
    ${noteHtml()}
    <div class="spacer"></div>
  </div>`,

  importPhrase: () => `${top(true)}<form class="pad" data-form="import-phrase">
    ${head('Import a recovery phrase', 'It becomes a separate wallet here, with its own accounts.', 'addWallet')}
    <div class="card field-group">
      <div><label for="ph">Recovery phrase (12 or 24 words)</label><textarea id="ph" name="mnemonic" autocomplete="off" spellcheck="false" required></textarea></div>
      <p class="small muted">Type the words in order, separated by spaces. They are stored only in this browser, encrypted with your password.</p>
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="addWallet" type="button">Back</button><button class="btn" type="submit">Import wallet</button></div>
  </form>`,

  importKey: () => `${top(true)}<form class="pad" data-form="import-key">
    ${head('Import a private key', 'The account is added under Imported.', 'addWallet')}
    <div class="card field-group">
      <div><label for="pk">Private key</label><input id="pk" name="key" type="password" autocomplete="off" spellcheck="false" placeholder="64 hexadecimal characters" required></div>
      <p class="small muted">Imported accounts are not covered by a recovery phrase: keep the private key yourself.</p>
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="addWallet" type="button">Back</button><button class="btn" type="submit">Import</button></div>
  </form>`,

  importJson: () => `${top(true)}<form class="pad" data-form="import-json">
    ${head('Import a keystore file', 'The encrypted JSON file of one account.', 'addWallet')}
    <div class="card field-group">
      ${keyfileField('importJson')}
      <div><label for="kp">Password of the file</label><input id="kp" name="password" type="password" autocomplete="off" required></div>
      <p class="small muted">Not the password of this wallet. The file and its password are not kept.</p>
    </div>
    ${noteHtml()}
    <div class="spacer"></div>
    <div class="row"><button class="btn ghost" data-act="go" data-view="addWallet" type="button">Back</button><button class="btn" type="submit">Import</button></div>
  </form>`,

  approvals: () => `${top(true)}<div class="pad">
    ${head('Permissions', 'Contracts allowed to move your tokens. Remove the ones you no longer use.')}
    <div class="card list" id="approvals">${view.approvals ? (view.approvals.list.length ? view.approvals.list.map((p, i) => `<div class="item">${avatar(p.symbol || p.name)}<span class="grow"><span>${p.kind === 'all' ? 'All NFTs in ' + esc(p.name) : (p.unlimited ? 'Unlimited ' : esc(units(p.allowance, p.decimals)) + ' ') + esc(p.symbol)}</span><span class="small muted mono">spender ${esc(short(p.spender))}</span></span><button class="link danger" data-act="revoke" data-index="${i}" type="button">Revoke</button></div>`).join('') : empty('shield', 'No contract can move your tokens on this network.')) : '<div class="skeleton"></div><div class="skeleton"></div>'}</div>
    ${view.approvals && !view.approvals.scanned ? '<p class="small muted">The chain could not be searched fully: this list shows permissions given through this wallet.</p>' : ''}
    <p class="small muted">Revoking sends a transaction and costs a small fee.</p>
    ${noteHtml()}
    <div class="spacer"></div>
  </div>`,

  settings: () => `${top(true)}<div class="pad">
    ${head('Settings')}
    <div class="card field-group">
      <div><label for="al">Lock automatically after</label><select id="al" class="field" data-change="autolock">${st.autoLockChoices.map((m) => `<option value="${m}"${m === st.autoLock ? ' selected' : ''}>${m < 60 ? m + (m === 1 ? ' minute' : ' minutes') : m / 60 + (m === 60 ? ' hour' : ' hours')}</option>`).join('')}</select></div>
      <p class="small muted" id="locktimer">The wallet also locks when the browser closes.</p>
    </div>
    <div class="card field-group">
      <div><label for="cur">Show values in</label><select id="cur" class="field" data-change="fiat">${MARKET.fiats.map((f) => `<option value="${esc(f.code)}"${f.code === st.fiat ? ' selected' : ''}>${esc(f.code.toUpperCase())} · ${esc(f.name)}</option>`).join('')}</select></div>
      <p class="small muted">Market prices from ${esc(MARKET.source)}, through the OysBio explorer; only the list of coins is asked for, never your address.</p>
    </div>
    <button class="card nav-row" data-act="go" data-view="approvals" type="button"><span class="fi">${ic('shield')}</span><span class="grow"><b>Token permissions</b><span class="small muted">See and revoke what contracts may spend</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="networks" type="button"><span class="fi">${ic('globe')}</span><span class="grow"><b>Networks</b><span class="small muted">Ethereum, Base, BNB Chain and more; add a network or change an RPC</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="accounts" type="button"><span class="fi">${ic('user')}</span><span class="grow"><b>Accounts</b><span class="small muted">Add an account or import a private key</span></span>${ic('next')}</button>
    <button class="card nav-row" data-act="go" data-view="addToken" type="button"><span class="fi">${ic('coins')}</span><span class="grow"><b>Tokens</b><span class="small muted">Add or remove a token</span></span>${ic('next')}</button>
    <div class="card list"><h2>Connected sites</h2>${st.sites.length ? st.sites.map((o) => `<div class="item"><span class="fi">${ic('globe')}</span><span class="grow"><span>${esc(o.replace(/^https?:\/\//, ''))}</span></span><button class="link" data-act="disconnect" data-origin="${esc(o)}" type="button">Disconnect</button></div>`).join('') : '<p class="small muted">No site is connected.</p>'}</div>
    ${view.revealed ? `${[...(view.mnemonic ? [{ name: 'Wallet 1', mnemonic: view.mnemonic }] : []), ...(view.phrases || [])].map((p) => `<div class="card"><h2>${esc(p.name)} · recovery phrase</h2>${words(p.mnemonic)}</div>`).join('')}<div class="note warn">Anyone who sees these words can take your coins.</div><button class="btn ghost" data-act="hide-phrase" type="button">Hide</button>` : !(st.wallets || []).length ? '' : `
    <form class="card field-group" data-form="reveal">
      <h2>Show the recovery phrase${(st.wallets || []).length > 1 ? 's' : ''}</h2>
      <div><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required></div>
      <button class="btn ghost" type="submit">Show</button>
    </form>`}
    <form class="card field-group" data-form="change-password">
      <h2>Change the password</h2>
      <div><label for="cp1">Current password</label><input id="cp1" name="current" type="password" autocomplete="current-password" required></div>
      <div><label for="cp2">New password (at least 8 characters)</label><input id="cp2" name="next" type="password" autocomplete="new-password" required minlength="8"></div>
      <div><label for="cp3">Repeat the new password</label><input id="cp3" name="again" type="password" autocomplete="new-password" required></div>
      <button class="btn ghost" type="submit">Change password</button>
    </form>
    <div class="card"><h2>About</h2><p class="muted small">OysBio Wallet ${esc(st.version)} · <a href="https://oys.bio/wallet-privacy.html" target="_blank" rel="noreferrer">Privacy policy</a></p><button class="link danger" data-act="go" data-view="reset" type="button">Erase this wallet…</button></div>
    ${noteHtml()}
    <div class="spacer"></div>
  </div>`,

  approve: () => {
    const p = st.pending[0];
    const a = st.accounts[st.selected];
    const more = st.pending.length > 1 ? `<p class="small muted center">${st.pending.length - 1} more request(s) waiting.</p>` : '';
    // a transaction or token request belongs to the network the site asked on (OYS-217): it is shown with that
    // network, and if the wallet has moved to another one since, it can only be rejected
    const bound = p.kind === 'tx' || p.kind === 'watch';
    const rn = (bound && st.networks.find((x) => x.key === p.payload.network)) || st.network;
    const moved = bound && p.payload.network !== st.network.key;
    const movedNote = moved ? `<div class="note bad" id="moved">The wallet is now on ${esc(st.network.name)}, but this request was made on ${esc(rn.name)}. It cannot be confirmed here: reject it and ask again from the site.</div>` : '';
    let title, body, yes = 'Approve';
    if (p.kind === 'connect') {
      title = 'Connect to this site?';
      body = `<div class="card"><p>The site will see the address of <b>${esc(a.name)}</b> (<span class="mono">${esc(short(a.address))}</span>) and can ask you to sign.</p><p class="small muted">It cannot move anything without your approval.</p></div>`;
      yes = 'Connect';
    } else if (p.kind === 'watch') {
      const t = p.payload.token;
      title = 'Add this token?';
      body = `<div class="card list"><div class="item">${avatar(t.symbol)}<span class="grow"><span>${esc(t.symbol)}</span><span class="small muted">${esc(t.name)}</span></span></div></div><dl class="card kv"><dt>Contract</dt><dd class="mono">${esc(t.address)}</dd><dt>Decimals</dt><dd>${esc(t.decimals)}</dd></dl><div class="note warn">Anyone can create a token with any name. Add it only if you trust this site.</div>`;
      yes = 'Add token';
    } else if (p.kind === 'addChain') {
      const n = p.payload.network;
      title = 'Add this network?';
      body = `<dl class="card kv"><dt>Network</dt><dd>${esc(n.name)}</dd><dt>Chain ID</dt><dd>${esc(n.id)}</dd><dt>RPC</dt><dd class="mono">${esc(n.rpc)}</dd><dt>Coin</dt><dd>${esc(n.symbol)}</dd>${n.explorer ? `<dt>Explorer</dt><dd class="mono">${esc(n.explorer)}</dd>` : ''}</dl><div class="note warn">The wallet asks this RPC for its chain ID first. Your address is sent to the RPC when you use the network: add it only if you trust this site.</div>`;
      yes = 'Add and switch';
    } else if (p.kind === 'switchChain') {
      // a site that is not connected asks to move the wallet to a network it already knows (0.7.1)
      const to = st.networks.find((x) => x.key === p.payload.network) || { name: p.payload.network, symbol: '' };
      title = 'Switch network?';
      body = `<dl class="card kv"><dt>From</dt><dd>${esc(st.network.name)}</dd><dt>To</dt><dd>${esc(to.name)}</dd>${to.id ? `<dt>Chain ID</dt><dd>${esc(to.id)}</dd>` : ''}${to.symbol ? `<dt>Coin</dt><dd>${esc(to.symbol)}</dd>` : ''}</dl><p class="muted small">This site is not connected: it does not see your address, and switching shares nothing with it.</p>`;
      yes = 'Switch network';
    } else if (p.kind === 'sign') {
      title = 'Sign this message?';
      const hash = p.payload.text == null && /^0x[0-9a-fA-F]{64}$/.test(p.payload.data);
      body = `<dl class="card kv"><dt>Account</dt><dd>${esc(a.name)} <span class="mono">${esc(short(a.address))}</span></dd></dl><pre class="msg">${esc(p.payload.text != null ? p.payload.text : p.payload.data)}</pre>${p.payload.hidden ? '<div class="note warn">This message contains invisible characters that change how text reads (shown above as [U+…]). Do not sign it unless you know why they are there.</div>' : ''}${hash ? '<div class="note bad">This is a 32-byte value, not readable text. It may be the hash of an order or a transaction: signing it can approve something you cannot see here.</div>' : ''}<p class="muted small">Signing costs nothing. Only sign messages you understand.</p>`;
      yes = 'Sign';
    } else if (p.kind === 'typed') {
      const t = p.payload.typed;
      title = 'Sign this data?';
      const cid = t.domain && t.domain.chainId != null ? Number(t.domain.chainId) : null;
      const cnet = cid != null ? st.networks.find((x) => Number(x.id) === cid) : null;
      body = `<dl class="card kv"><dt>Account</dt><dd>${esc(a.name)} <span class="mono">${esc(short(a.address))}</span></dd><dt>Type</dt><dd>${esc(t.primaryType)}</dd><dt>App</dt><dd>${esc((t.domain && t.domain.name) || '—')}</dd>${cid != null ? `<dt>Chain</dt><dd>${esc(cnet ? cnet.name : 'Chain ' + cid)}</dd>` : ''}${t.domain && t.domain.verifyingContract ? `<dt>Contract</dt><dd class="mono">${esc(t.domain.verifyingContract)}</dd>` : ''}</dl>${permitHtml(t)}<pre class="msg">${esc(JSON.stringify(t.message, null, 2))}</pre><div class="note warn">A signature like this can authorise a contract to act for you. Sign only if you trust this site.</div>`;
      yes = 'Sign';
    } else {
      const t = p.payload.tx || {};
      const value = t.value ? units(BigInt(t.value).toString()) : '0';
      const hasData = (t.data || t.input || '0x') !== '0x';
      title = hasData ? 'Approve this contract call?' : 'Send this payment?';
      body = `<div id="describe"></div><dl class="card kv"><dt>Network</dt><dd>${esc(rn.name)}</dd><dt>From</dt><dd class="mono">${esc(short(a.address))}</dd><dt>To</dt><dd class="mono">${esc(t.to || 'New contract')}</dd><dt>Amount</dt><dd>${esc(value)} ${esc(rn.symbol)}</dd>${hasData ? `<dt>Data</dt><dd class="mono">${esc(String(t.data || t.input).slice(0, 42))}…</dd>` : ''}<dt>Fee, at most</dt><dd id="fee">…</dd></dl>${hasData ? '<div class="note warn" id="callwarn">This calls a contract. Continue only if you trust this site.</div>' : ''}`;
      yes = 'Confirm';
    }
    return `${top(false)}<div class="pad">
      <div class="on-band head"><div><p class="muted small">Request from</p><div class="origin"><span class="fi">${ic('globe')}</span>${esc(p.origin.replace(/^https?:\/\//, ''))}</div></div></div>
      <h1 class="ask">${title}</h1>${movedNote}${body}${noteHtml()}${more}
      <div class="spacer"></div>
      <div class="row"><button class="btn ghost" data-act="resolve" data-id="${esc(p.id)}" data-approve="0" type="button"${busy ? ' disabled' : ''}>Reject</button><button class="btn" data-act="resolve" data-id="${esc(p.id)}" data-approve="1" data-hold="1" type="button" disabled>${yes}</button></div>
    </div>`;
  },
};

// Permit (EIP-2612), Permit2 and Seaport messages in words: who may take which token, how much, until when
function permitHtml(t) {
  const m = t.message || {};
  const big = (v) => { try { return BigInt(v); } catch { return null; } };
  const amt = (v) => { const x = big(v); if (x == null) return esc(String(v)); return x >= 2n ** 160n - 1n ? '<b>an unlimited amount</b>' : `<b>${esc(x.toString())}</b> (smallest units)`; };
  const when = (v) => { const x = Number(v); if (!Number.isFinite(x) || x <= 0) return 'no end date'; if (x > 1e11) return 'no end date'; return esc(new Date(x * 1000).toISOString().slice(0, 16).replace('T', ' ')) + ' UTC'; };
  const who = (v) => `<span class="mono">${esc(short(String(v || '')))}</span>`;
  let lines = [];
  if (t.primaryType === 'Permit' && m.spender != null) lines = [`Lets ${who(m.spender)} spend ${amt(m.value)} of the token at ${who(t.domain && t.domain.verifyingContract)}, until ${when(m.deadline)}.`];
  else if (t.primaryType === 'PermitSingle' && m.details) lines = [`Permit2: lets ${who(m.spender)} take ${amt(m.details.amount)} of ${who(m.details.token)}, allowance until ${when(m.details.expiration)}, signature valid until ${when(m.sigDeadline)}.`];
  else if (t.primaryType === 'PermitBatch' && Array.isArray(m.details)) lines = m.details.slice(0, 6).map((d) => `Permit2: lets ${who(m.spender)} take ${amt(d.amount)} of ${who(d.token)} until ${when(d.expiration)}.`);
  else if (/PermitTransferFrom$/.test(t.primaryType) && m.permitted) lines = [].concat(m.permitted).slice(0, 6).map((x) => `Permit2: lets ${who(m.spender)} move ${amt(x.amount)} of ${who(x.token)} once, until ${when(m.deadline)}.`);
  else if (t.primaryType === 'OrderComponents' && Array.isArray(m.offer)) lines = [`Seaport order: you offer ${m.offer.length} item(s) and receive ${(m.consideration || []).length} payment(s), valid until ${when(m.endTime)}.`];
  return lines.length ? `<div class="note bad">${lines.join('<br>')}</div>` : '';
}

function brBalHtml(bal) {
  if (bal && bal.balance != null) return `Balance ${esc(units(bal.balance, bal.decimals, 6))} ${esc(bal.symbol)} on ${esc(bal.network)} · <button class="link" data-act="bmax" type="button">Max</button>`;
  return view.balErr ? esc(view.balErr) : 'Balance …';
}
function brJobsHtml(jobs) {
  if (!jobs || !jobs.length) return '';
  return `<div class="card list br-jobs"><h2>Transfers</h2>${jobs.slice(0, 3).map((j) => `<div class="item"><span class="grow"><span>${esc(units(j.amount, j.fromDecimals, 6))} ${esc(j.fromSymbol)} → ${esc(j.toChain)}</span><span class="small muted">${esc(BR_NAMES[j.router] || j.router)}${j.mode === 'private' ? ', private' : ''} · ${j.trackUrl ? `<a href="${esc(j.trackUrl)}" target="_blank" rel="noreferrer">follow</a>` : j.explorer ? `<a href="${esc(j.explorer)}/tx/${esc(j.hash)}" target="_blank" rel="noreferrer">transaction</a>` : ''}</span></span><span class="tag${j.state === 'done' ? ' lime' : ''}">${esc(j.label || j.state)}</span></div>`).join('')}</div>`;
}
function brKey() { return `${view.mode || 'standard'}:${view.from}:${view.to}:${view.amount}`; }
function brRoutesHtml(routes, to) {
  if (!routes.length) return '<div class="note warn">No route for this pair right now.</div>';
  const usable = routes.filter((r) => !r.error && !r.tooCostly);
  const pick = view.pick && usable.some((r) => r.router === view.pick) ? view.pick : (usable.find((r) => r.best) || usable[0] || {}).router;
  return `<div class="card list br-routes" role="radiogroup" aria-label="Routes">${routes.map((r) => {
    const off = !!(r.error || r.tooCostly);
    return `<label class="item br-route${off ? ' off' : ''}${r.router === pick ? ' on' : ''}" data-router="${esc(r.router)}"><input type="radio" name="route" value="${esc(r.router)}"${r.router === pick ? ' checked' : ''}${off ? ' disabled' : ''}>
      <span class="grow"><span>${esc(BR_NAMES[r.router] || r.router)}${r.best ? ' <span class="tag lime">Best price</span>' : ''}${r.fastest ? ' <span class="tag">Fastest</span>' : ''}</span>
      <span class="small muted">${r.error ? `No route: ${esc(String(r.error).slice(0, 70))}` : `Cost ${esc(brUsd(r.totalUsd))}${r.costPct != null ? ` (${(r.costPct * 100).toFixed(2)}%)` : ''} · ${esc(brTime(r.timeSec))}${r.tooCostly ? ' · too costly at this amount' : ''}`}</span></span>
      ${r.error ? '' : `<span class="amount">${esc(units(r.amountOut, to ? to.decimals : 18, 6))}</span>`}</label>`;
  }).join('')}</div>${usable.length ? '' : '<div class="note warn">At this amount every route costs more than 5%: the fees there are mostly fixed. Send more.</div>'}`;
}
async function brBalance() {
  const id = view.from;
  view.balErr = '';
  try {
    const r = await call('bridgeBalance', { from: id });
    if (view.name === 'bridge' && view.from === id) { view.bal = { ...r, for: id }; const el = document.getElementById('br-bal'); if (el) el.innerHTML = brBalHtml(view.bal); }
  } catch (e) {
    if (view.name === 'bridge' && view.from === id) { view.balErr = `Balance not readable: ${(e.message || '').slice(0, 60)}`; const el = document.getElementById('br-bal'); if (el) el.innerHTML = brBalHtml(null); }
  }
}
function describeHtml(d) {
  if (!d) return '';
  if (d.action === 'transfer') return `<div class="card list"><div class="item">${avatar(d.token.symbol)}<span class="grow"><span>Send ${esc(units(d.amount, d.token.decimals))} ${esc(d.token.symbol)}</span><span class="small muted mono">to ${esc(short(d.to))}</span></span></div></div>`;
  if (d.action === 'approve') return `<div class="note ${d.unlimited ? 'bad' : 'warn'}">This lets <span class="mono">${esc(short(d.spender))}</span> spend ${d.unlimited ? '<b>an unlimited amount</b>' : `up to <b>${esc(units(d.amount, d.token.decimals))}</b>`} of your <b>${esc(d.token.symbol)}</b> at any time, until you remove the permission.</div>`;
  if (d.action === 'approveAll') return d.approved ? `<div class="note bad">This lets <span class="mono">${esc(short(d.operator))}</span> move <b>every NFT</b> you hold in this collection.</div>` : `<div class="note ok">This removes the permission of <span class="mono">${esc(short(d.operator))}</span> for this collection.</div>`;
  return '';
}

async function loadAssets(force) {
  const key = `${st.network.key}:${st.selected}:${st.accounts[st.selected].address}`;
  if (key !== pfKey) { pf = null; feed = null; pfKey = key; } else if (!force && pf && feed) return;
  const paint = () => {
    if (key !== pfKey) return;
    const l = document.getElementById('list');
    if (l) l.innerHTML = listHtml();
    const b = document.getElementById('bal');
    if (b && pf) b.textContent = units(pf.balance, 18, 4);
    const f = document.getElementById('fiat-slot');
    if (f) f.innerHTML = fiatTotalHtml();
    const c = document.querySelector('[data-tab="nfts"]');
    if (c && pf && pf.nfts.length && !c.querySelector('.count')) c.insertAdjacentHTML('beforeend', ` <span class="count">${pf.nfts.length}</span>`);
  };
  call('portfolio').then((r) => { if (key === pfKey) { pf = r; paint(); } }).catch(() => {});
  // prices are the same for every network and account; a failure only leaves the values out
  if (!st.network.testnet) call('prices').then((r) => { px = r; paint(); }).catch(() => {});
  call('activityFeed').then((r) => { if (key === pfKey) { feed = r; paint(); } }).catch(() => { feed = { rows: null }; paint(); });
}

async function render() {
  st = await call('state');
  let name = view.name;
  if (!st.hasWallet) name = ['create', 'restore', 'import', 'startKey', 'startJson', 'backup'].includes(name) ? name : 'welcome';
  else if (name === 'backup' && view.mnemonic) name = 'backup';
  else if (!st.unlocked) name = name === 'reset' ? 'reset' : 'unlock';
  else if (st.pending.length) name = 'approve';
  else if (approveMode && !st.pending.length) {
    if ((await call('closing')).stay) return render();
    return window.close();
  }
  else if (!screens[name] || ['welcome', 'create', 'import', 'unlock'].includes(name)) name = 'home';
  app.dataset.screen = name;
  app.innerHTML = screens[name]();
  // the network picker stays open across a redraw of the screen under it (only where the header has the network)
  if (netSheet && app.querySelector('.net-pill')) app.insertAdjacentHTML('beforeend', netSheetHtml());
  else netSheet = null;
  if (st.unlocked && ['home', 'send', 'addToken', 'swap'].includes(name)) loadAssets(false);
  if (name === 'swap' && !view.dex && !view.dexLoading) {
    view.dexLoading = true;
    call('swapInfo').then((d) => {
      if (view.name !== 'swap') return;
      view.dex = d;
      if (d.enabled && view.to == null) {
        const pick = d.tokens.find((t) => t.listed && !t.wrapped && t.address !== 'native');
        view.to = pick ? pick.address : '';
      }
      if (view.from == null) view.from = '';
      render();
    }).catch(fail);
  }
  if (name === 'bridge' && st.network.testnet && !view.pinfo && !view.pinfoLoading) {
    view.pinfoLoading = true;
    call('privateInfo').then((p) => { if (view.name === 'bridge') { view.pinfo = p; render(); } }).catch(fail);
  }
  if (name === 'bridge' && !st.network.testnet && view.binfo && view.bjobs == null && !view.bjobsLoading) {
    view.bjobsLoading = true;
    call('bridgeJobs').then((r) => { if (view.name === 'bridge') { view.bjobs = r.jobs; const el = document.getElementById('br-jobs'); if (el) el.innerHTML = brJobsHtml(r.jobs); } }).catch(() => {});
  }
  if (name === 'bridge' && !st.network.testnet && !view.binfo && !view.binfoLoading) {
    view.binfoLoading = true;
    call('bridgeInfo').then((b) => {
      if (view.name !== 'bridge') return;
      view.binfo = b;
      if (b.enabled) {
        if (!view.from || !b.assets.some((a) => a.id === view.from && a.chainId)) view.from = (b.assets.find((a) => a.id === 'base-eth') || b.assets.find((a) => a.chainId) || {}).id;
        if (!view.to || !b.assets.some((a) => a.id === view.to)) view.to = (b.assets.find((a) => a.id === 'arb-eth' && a.id !== view.from) || b.assets.find((a) => a.id !== view.from) || {}).id;
        brBalance();
      }
      render();
    }).catch(fail);
    view.bjobsLoading = true;
    call('bridgeJobs').then((r) => { if (view.name === 'bridge') { view.bjobs = r.jobs; const el = document.getElementById('br-jobs'); if (el) el.innerHTML = brJobsHtml(r.jobs); } }).catch(() => {});
  }
  if (name === 'approvals' && !view.approvals) {
    const net = st && st.network ? st.network.key : '';
    call('approvals').then((r) => { if (view.name === 'approvals') { view.approvals = { ...r, net }; render(); } }).catch(fail);
  }
  if (name === 'settings') tick();
  if (name === 'accounts') { const on = app.querySelector('.tag.lime'); if (on) on.closest('.item').scrollIntoView({ block: 'nearest' }); }
  if (name === 'nft' && view.nft) loadMedia([view.nft]);
  if (name === 'approve' && st.pending[0].kind === 'tx') {
    call('preview', { id: st.pending[0].id }).then((r) => {
      const el = document.getElementById('fee');
      if (el) el.textContent = r.quote ? `${feeText(r.quote.maxFee)} ${st.network.symbol}${r.quote.enough ? '' : ' (balance too low)'}` : r.quoteError ? `Cannot estimate: ${r.quoteError}` : '—';
      const d = document.getElementById('describe');
      if (d && r.describe) { d.innerHTML = describeHtml(r.describe); const w = document.getElementById('callwarn'); if (w) w.remove(); }
    }).catch(() => {});
  }
}
function tick() {
  const el = document.getElementById('locktimer');
  if (!el || !st.locksAt) return;
  const left = Math.max(0, st.locksAt - Date.now());
  const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
  el.textContent = `Locks in ${m}:${String(s).padStart(2, '0')} if you do nothing. It also locks when the browser closes.`;
  setTimeout(() => { if (view.name === 'settings') tick(); }, 1000);
}
const go = (name, extra = {}) => { const back = name === 'bridge' && view.name === 'bridgeReview' && view.back ? view.back : {}; view = { name, ...back, ...extra }; note = null; return render(); };
const fail = (e) => { note = { kind: 'bad', text: e.message || String(e) }; busy = false; return render(); };

// Amount shortcuts (25%, 50%, 75%, Max): a share of the balance of the chosen asset, written into the amount field.
// For the coin the fee is kept back, so "Max" is the most that can really be sent. Exact integer arithmetic on the
// smallest unit; the field gets a plain decimal number (no thousands separators), which is what "Review" accepts.
const plain = (raw, decimals) => {
  const s = raw.toString().padStart(decimals + 1, '0');
  const whole = decimals ? s.slice(0, -decimals) : s;
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, '') : '';
  return frac ? `${whole}.${frac}` : whole;
};
async function fillAmount(pct) {
  const input = document.getElementById('am');
  if (!input) return;
  const form = input.closest('form');
  const v = Object.fromEntries(new FormData(form).entries());
  let amount;
  let hint = '';
  if (view.name === 'nft') {
    amount = String(view.nft.amount);
  } else {
    if (!pf) pf = await call('portfolio');
    const share = (raw) => (pct >= 100 ? raw : (raw * BigInt(pct)) / 100n);
    const assetSel = view.name === 'swap' ? v.from : v.asset;
    if (assetSel) {
      const t = pf.tokens.find((x) => same(x.address, assetSel));
      if (!t) throw new Error('This token is not in your list any more. Go back and choose it again.');
      const raw = BigInt(t.balance);
      if (raw <= 0n) throw new Error(`You hold no ${t.symbol}.`);
      amount = plain(share(raw), t.decimals);
      hint = `${pct >= 100 ? 'All' : pct + '%'} of ${units(t.balance, t.decimals)} ${t.symbol}`;
    } else {
      const r = await call('spendable', { to: view.name === 'swap' ? undefined : v.to });
      // a swap uses up to about 20 times the gas of a plain transfer: keep that much back for its fee
      if (view.name === 'swap') r.reserve = (BigInt(r.reserve) * 20n).toString();
      const max = BigInt(r.balance) - BigInt(r.reserve);
      if (max <= 0n) throw new Error(`Not enough ${st.network.symbol} to pay the network fee.`);
      const want = share(BigInt(r.balance));
      amount = plain(want > max ? max : want, 18);
      hint = pct >= 100 || want > max
        ? `Max keeps ${feeText(plain(BigInt(r.reserve), 18))} ${st.network.symbol} for the fee`
        : `${pct}% of ${units(r.balance)} ${st.network.symbol}`;
    }
  }
  if (view.name === 'swap') {
    view = { ...view, from: v.from || '', to: v.to || '', amount, hint, q: null };
    note = null;
    return render();
  }
  if (view.quote) {
    // a reviewed amount changed: back to "Review" with the new amount
    view = { ...view, to: v.to, asset: v.asset || '', amount, hint, quote: null };
    note = null;
    return render();
  }
  view.hint = hint;
  input.value = amount;
  const h = document.getElementById('am-hint');
  if (h) h.textContent = hint;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

app.addEventListener('click', async (e) => {
  // a click anywhere else closes the open menu of a network
  if (netSheet && netSheet.menu && !e.target.closest('.nmenu, [data-act="net-menu"]')) { netSheet.menu = null; paintNets(); }
  const b = e.target.closest('[data-act]');
  if (!b || busy) return;
  const act = b.dataset.act;
  try {
    if (act === 'net-open') return openNets();
    if (act === 'net-close') return closeNets();
    if (act === 'net-menu') {
      netSheet.menu = netSheet.menu === b.dataset.key ? null : b.dataset.key;
      paintNets();
      const m = app.querySelector('.nmenu');
      if (m) { m.scrollIntoView({ block: 'nearest' }); m.querySelector('[role="menuitem"]').focus({ preventScroll: true }); }
      return;
    }
    if (act === 'net-add') { netSheet = null; return go('network'); }
    if (act === 'net-pick') {
      const key = b.dataset.key;
      netSheet = null;
      if (key !== st.network.key) {
        await call('setNetwork', { key });
        pf = null; feed = null;
        view = { name: ['send', 'nft', 'addToken', 'swap'].includes(view.name) ? 'home' : view.name };
      }
      return render();
    }
    if (act === 'go') return go(b.dataset.view);
    if (act === 'tab') { tab = b.dataset.tab; return render(); }
    if (act === 'lock') { await call('lock'); pf = null; feed = null; return go('home'); }
    if (act === 'copy') { await navigator.clipboard.writeText(b.dataset.text); note = { kind: 'ok', text: 'Address copied.' }; return render(); }
    if (act === 'soon') { note = { kind: 'ok', text: b.dataset.what + ' is coming soon to OysBio Wallet.' }; return render(); }
    if (act === 'backup-done') return go('home');
    if (act === 'hide-phrase') return go('settings');
    if (act === 'send-asset') return go('send', { asset: b.dataset.asset });
    if (act === 'pct') {
      // keep what is typed if this fails and the screen is drawn again with the error
      const f = b.closest('form');
      if (f && view.name === 'send') {
        const v = Object.fromEntries(new FormData(f).entries());
        const changed = view.to !== v.to || view.amount !== v.amount || (view.asset || '') !== (v.asset || '');
        view = { ...view, to: v.to, amount: v.amount, asset: v.asset || '', quote: changed ? null : view.quote };
      }
      return await fillAmount(Number(b.dataset.pct));
    }
    if (act === 'nft') return go('nft', { nft: pf.nfts[Number(b.dataset.index)] });
    if (act === 'select') { await call('select', { index: Number(b.dataset.index) }); return go('home'); }
    if (act === 'add-account') {
      await call('addAccount', { wallet: Number(b.dataset.wallet || 0) });
      await go('accounts');
      note = { kind: 'ok', text: `${st.accounts[st.selected].name} added and in use.` };
      return render();
    }
    if (act === 'new-wallet') {
      const r = await call('addWallet', {});
      pf = null; feed = null;
      return go('backup', { mnemonic: r.mnemonic, wallet: r.wallet });
    }
    if (act === 'disconnect') { await call('disconnect', { origin: b.dataset.origin }); return render(); }
    if (act === 'bmode' || act === 'bto' || act === 'bmine' || act === 'bmax') {
      const f = b.closest('form');
      if (f) { const v = Object.fromEntries(new FormData(f).entries()); view.amount = v.amount; if (v.recipient != null && v.recipient !== '') view.recipient = v.recipient; }
      if (act === 'bmode') { view.mode = b.dataset.mode; view.routes = null; view.recipient = view.mode === 'private' ? '' : view.recipient; view.toEdit = false; }
      if (act === 'bto') { view.toEdit = true; view.recipient = ''; }
      if (act === 'bmine') { view.toEdit = false; view.recipient = st.accounts[st.selected].address; }
      if (act === 'bmax' && view.bal && view.bal.balance != null) {
        const raw = BigInt(view.bal.balance) - BigInt(view.bal.reserve || 0);
        view.amount = raw > 0n ? plain(raw, view.bal.decimals) : '0';
        view.routes = null;
      }
      note = null;
      return render();
    }
    if (act === 'bconfirm') {
      busy = true;
      await render();
      const r = await call('bridgeConfirm', { id: view.planId });
      busy = false;
      const keep = { mode: view.plan.mode, from: view.plan.from, to: view.plan.to, amount: '', routes: null, bjobs: null, bjobsLoading: false };
      await go('bridge', keep);
      note = { kind: 'ok', text: `Sent from ${r.job.fromChain}. Transaction ${short(r.hash)}. Follow it under Transfers.` };
      return render();
    }
    if (act === 'net-edit') { netSheet = null; return go('network', { key: b.dataset.key }); }
    if (act === 'net-remove') {
      await call('removeNetwork', { key: b.dataset.key });
      pf = null; feed = null;
      if (netSheet) netSheet.menu = null;
      note = { kind: 'ok', text: 'Network removed.' };
      return render();
    }
    if (act === 'revoke') {
      const p = view.approvals.list[Number(b.dataset.index)];
      busy = true;
      const r = await call('revoke', { kind: p.kind, token: p.token, spender: p.spender, network: view.approvals.net || st.network.key });
      busy = false;
      view.approvals.list.splice(Number(b.dataset.index), 1);
      note = { kind: 'ok', text: `Permission removed. Transaction ${short(r.hash)}` };
      return render();
    }
    if (act === 'remove-token') { await call('removeToken', { address: b.dataset.address }); pf = null; await render(); return loadAssets(true); }
    if (act === 'resolve') {
      if (b.dataset.approve === '1' && (b.dataset.id !== heldId || Date.now() - heldAt < 1000)) return;
      busy = true;
      await render();
      const r = await call('resolve', { id: b.dataset.id, approve: b.dataset.approve === '1' });
      busy = false;
      pf = null; feed = null;
      note = r.error ? { kind: 'bad', text: r.error } : null;
      return render();
    }
  } catch (err) {
    return fail(err);
  }
});

// Confirm on a request that just appeared, or in a window that just got focus, is off for one second: a double
// click on the previous request (or on a page under the window) cannot confirm this one (audit 3 Dec 2026)
let heldId = null;
let heldAt = 0;
function holdConfirm(reset) {
  const b = document.querySelector('[data-hold="1"]');
  if (!b) return;
  if (reset || b.dataset.id !== heldId) { heldId = b.dataset.id; heldAt = Date.now(); }
  b.disabled = true;
  const left = Math.max(0, 1000 - (Date.now() - heldAt));
  setTimeout(() => {
    const x = document.querySelector('[data-hold="1"]');
    if (x && x.dataset.id === heldId && !busy && !document.getElementById('moved') && Date.now() - heldAt >= 1000) x.disabled = false;
    else if (x && x.dataset.id === heldId && !busy && !document.getElementById('moved')) holdConfirm(false);
  }, left + 20);
}
new MutationObserver(() => holdConfirm(false)).observe(app, { childList: true, subtree: true });
window.addEventListener('focus', () => holdConfirm(true));

app.addEventListener('input', (e) => {
  if (netSheet && e.target && e.target.id === 'net-q') { netSheet.q = e.target.value; netSheet.menu = null; return paintNets(); }
  if (view.name !== 'bridge' || !e.target || e.target.id !== 'am') return;
  if (view.routes) { view.routes = null; const r = document.getElementById('br-routes'); if (r) r.innerHTML = ''; const g = document.getElementById('br-go'); if (g) g.textContent = 'Compare routes'; }
});

app.addEventListener('change', async (e) => {
  const what = e.target.dataset.change;
  try {
    if (what === 'net-test') {
      showTest = e.target.checked;
      try { localStorage.setItem('oys_show_test', showTest ? '1' : '0'); } catch {}
      paintNets();
      const t = document.getElementById('net-test');
      if (t) t.focus();
    } else if (what === 'fiat') {
      await call('setFiat', { code: e.target.value });
      note = { kind: 'ok', text: `Values are now shown in ${fiatOf(MARKET, e.target.value).name}.` };
      await render();
    } else if (what === 'autolock') {
      await call('setAutoLock', { minutes: Number(e.target.value) });
      note = { kind: 'ok', text: 'Lock time saved.' };
      await render();
    } else if (what === 'keyfile') {
      // the keystore file is read here and kept only in this screen until it is imported
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (file.size > 64 * 1024) throw new Error('This file is too large to be a keystore file.');
      const text = await file.text();
      let info;
      try {
        const j = JSON.parse(text);
        const ok = j && (j.crypto || j.Crypto) && Number(j.version) === 3;
        info = !ok ? 'Not an Ethereum keystore file (version 3)' : j.address ? `Account ${short('0x' + String(j.address).replace(/^0x/i, ''))}` : 'Keystore file, version 3';
      } catch {
        info = 'This is not a JSON file';
      }
      view.json = text;
      view.fileName = file.name;
      view.fileInfo = info;
      document.getElementById('kf-name').textContent = file.name;
      document.getElementById('kf-info').textContent = info;
    } else if (what === 'bridge') {
      const f = e.target.closest('form');
      const v = Object.fromEntries(new FormData(f).entries());
      const fromChanged = v.from !== view.from;
      const t = view.binfo && view.binfo.assets.find((a) => a.id === v.to);
      view = { ...view, from: v.from, to: v.to, amount: v.amount, routes: null, recipient: t && view.recipient && ((t.evm && /^0x[0-9a-fA-F]{40}$/.test(view.recipient)) || (!t.evm && !/^0x/.test(view.recipient))) ? view.recipient : '' };
      if (fromChanged) { view.bal = null; brBalance(); }
      note = null;
      await render();
    } else if (what === 'swap') {
      const f = e.target.closest('form');
      const v = Object.fromEntries(new FormData(f).entries());
      view = { ...view, from: v.from || '', to: v.to || '', amount: v.amount, q: null, hint: '' };
      note = null;
      await render();
    } else if (what === 'asset') {
      view.asset = e.target.value;
      view.quote = null;
      view.hint = '';
      const h = document.getElementById('am-hint');
      if (h) h.textContent = '';
    }
  } catch (err) {
    fail(err);
  }
});

// Escape closes the menu of a network first, then the network picker
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !netSheet) return;
  e.preventDefault();
  if (netSheet.menu) { netSheet.menu = null; paintNets(); } else closeNets();
});

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  const f = e.target;
  const v = Object.fromEntries(new FormData(f).entries());
  try {
    switch (f.dataset.form) {
      case 'create':
      case 'import':
      case 'start-key':
      case 'start-json': {
        if (v.password !== v.again) throw new Error('The two passwords are not the same.');
        const args = { password: v.password };
        if (f.dataset.form === 'import') args.mnemonic = v.mnemonic;
        if (f.dataset.form === 'start-key') args.key = v.key;
        if (f.dataset.form === 'start-json') {
          args.json = view.json || v.json;
          args.filePassword = v.filePassword;
          if (!args.json || !String(args.json).trim()) throw new Error('Choose a keystore file or paste its text.');
          // scrypt can take a few seconds: the screen is not drawn again meanwhile, so nothing typed is lost
          busy = true;
          const btn = f.querySelector('button[type="submit"]');
          if (btn) { btn.disabled = true; btn.textContent = 'Decrypting…'; }
        }
        const r = await call('create', args);
        busy = false;
        return r.mnemonic ? go('backup', { mnemonic: r.mnemonic }) : go('home');
      }
      case 'unlock':
        await call('unlock', { password: v.password });
        return go('home');
      case 'reset':
        await call('reset', { confirm: v.confirm });
        pf = null; feed = null;
        return go('welcome');
      case 'reveal': {
        const r = await call('reveal', { password: v.password });
        return go('settings', { revealed: true, mnemonic: r.mnemonic, phrases: r.phrases || [] });
      }
      case 'change-password':
        if (v.next !== v.again) throw new Error('The two new passwords are not the same.');
        await call('changePassword', { current: v.current, next: v.next });
        await go('settings');
        note = { kind: 'ok', text: 'Password changed.' };
        return render();
      case 'import-key':
        await call('importKey', { key: v.key });
        pf = null; feed = null;
        await go('accounts');
        note = { kind: 'ok', text: `${st.accounts[st.selected].name} imported and in use.` };
        return render();
      case 'import-phrase': {
        const r = await call('addWallet', { mnemonic: v.mnemonic });
        pf = null; feed = null;
        await go('accounts');
        note = { kind: 'ok', text: `${r.wallet} added. Its first account is in use.` };
        return render();
      }
      case 'import-json': {
        const json = view.json || v.json;
        if (!json || !String(json).trim()) throw new Error('Choose a keystore file or paste its text.');
        // decrypting can take a few seconds (scrypt); the screen is not drawn again meanwhile, so nothing typed is lost
        busy = true;
        const btn = f.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'Decrypting…'; }
        const r = await call('importKeystore', { json, password: v.password });
        busy = false;
        pf = null; feed = null;
        await go('accounts');
        note = { kind: 'ok', text: `Account ${short(r.address)} imported and in use.` };
        return render();
      }
      case 'network': {
        const editing = !!view.key;
        view.draft = v;
        busy = true;
        const btn = f.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'Asking the RPC…'; }
        try {
          if (view.key) await call('setRpc', { key: view.key, rpc: v.rpc });
          else await call('addNetwork', { name: v.name, rpc: v.rpc, chainId: v.chainId, symbol: v.symbol, explorer: v.explorer });
        } finally {
          busy = false;
        }
        pf = null; feed = null;
        await go('networks');
        note = { kind: 'ok', text: editing ? 'RPC saved.' : 'Network added. Choose it at the top.' };
        return render();
      }
      case 'add-token': {
        const r = await call('addToken', { address: v.address });
        pf = null;
        tab = 'tokens';
        await go('home');
        note = { kind: 'ok', text: `${r.token.symbol} added.` };
        return render();
      }
      case 'bridge': {
        const b = view.binfo;
        if (!b || !b.enabled) return;
        const fromA = b.assets.find((a) => a.id === v.from);
        const toA = b.assets.find((a) => a.id === v.to);
        if (!fromA || !toA || v.from === v.to) throw new Error('Choose two different assets.');
        const amount = toUnits(v.amount, fromA.decimals);
        if (amount == null || amount <= 0n) throw new Error(`Enter an amount of ${fromA.symbol}.`);
        const toWallet = toA.evm && (view.mode || 'standard') === 'standard' && !view.toEdit;
        const recipient = toWallet ? st.accounts[st.selected].address : String(v.recipient || '').trim();
        if (!recipient) throw new Error(`Enter the address on ${toA.chain}.`);
        view = { ...view, from: v.from, to: v.to, amount: v.amount, recipient: toWallet ? view.recipient : recipient };
        const key = brKey();
        if (!view.routes || view.routesFor !== key) {
          busy = true;
          const btn = f.querySelector('button[type="submit"]');
          if (btn) { btn.disabled = true; btn.textContent = 'Comparing routes…'; }
          try {
            const { routes } = await call('bridgeRoutes', { mode: view.mode || 'standard', from: v.from, to: v.to, amount: amount.toString() });
            view.routes = routes;
            view.routesFor = key;
            view.pick = null;
          } finally {
            busy = false;
          }
          note = null;
          return render();
        }
        const router = v.route || (view.routes.find((r) => r.best) || {}).router;
        if (!router) throw new Error('Choose a route.');
        busy = true;
        const btn = f.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'Getting a firm quote…'; }
        try {
          const r = await call('bridgePrepare', { mode: view.mode || 'standard', router, from: v.from, to: v.to, amount: amount.toString(), recipient, estimates: view.routes });
          busy = false;
          const back = { mode: view.mode, from: v.from, to: v.to, amount: v.amount, recipient: view.recipient, toEdit: view.toEdit, binfo: view.binfo, bal: view.bal };
          return go('bridgeReview', { plan: r.plan, fee: r.fee, planId: r.id, back });
        } finally {
          busy = false;
        }
      }
      case 'swap': {
        const args = { fromToken: v.from || undefined, toToken: v.to || undefined, amount: v.amount, slippageBps: 50, network: st.network.key };
        const same3 = view.q && view.net === st.network.key && (view.from || '') === (v.from || '') && (view.to || '') === (v.to || '') && view.amount === v.amount;
        if (!same3) {
          busy = true;
          const btn = f.querySelector('button[type="submit"]');
          if (btn) { btn.disabled = true; btn.textContent = 'Asking the router…'; }
          const q = await call('swapQuote', args);
          busy = false;
          view = { ...view, from: v.from || '', to: v.to || '', amount: v.amount, q, net: args.network };
          note = null;
          return render();
        }
        busy = true;
        await render();
        const r = await call('swap', { ...args, network: view.net, minOut: view.q.minOut });
        busy = false;
        pf = null; feed = null;
        tab = 'activity';
        await go('home');
        note = { kind: 'ok', text: `${r.kind === 'swap' ? 'Swapped' : r.kind === 'wrap' ? 'Wrapped' : 'Unwrapped'} ${units(r.amountIn, r.fromDecimals)} ${r.fromSymbol} for ${r.kind === 'swap' ? 'about ' : ''}${units(r.amountOut, r.toDecimals)} ${r.toSymbol}. Transaction ${short(r.hash)}` };
        return render();
      }
      case 'send':
      case 'send-nft': {
        const nft = f.dataset.form === 'send-nft';
        const multi = nft && view.nft.kind === 'ERC-1155';
        const args = nft ? { to: v.to, nft: view.nft.token, tokenId: view.nft.tokenId, kind: view.nft.kind, amount: multi ? v.amount : undefined, network: st.network.key } : { to: v.to, amount: v.amount, token: v.asset || undefined, network: st.network.key };
        if (!view.quote || view.net !== st.network.key || view.to !== v.to || ((!nft || multi) && view.amount !== v.amount) || (!nft && (view.asset || '') !== (v.asset || ''))) {
          const quote = await call('quote', args);
          view = { ...view, to: v.to, amount: v.amount, asset: v.asset || '', quote, net: args.network };
          note = null;
          return render();
        }
        busy = true;
        await render();
        // signed only on the network of the review: the wallet refuses if a site switched it since
        const r = await call('send', { ...args, network: view.net });
        busy = false;
        pf = null; feed = null;
        tab = 'activity';
        await go('home');
        note = { kind: 'ok', text: `Sent. Transaction ${short(r.hash)}` };
        return render();
      }
    }
  } catch (err) {
    return fail(err);
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.pending && !busy) render().catch(() => {});
  // a site switched the network while a confirmation is open: draw it again, so it says so (OYS-217)
  else if (area === 'local' && changes.network && !busy && app.dataset.screen === 'approve') render().catch(() => {});
  // ... or anywhere else in the wallet (a connected site may switch it at any time): drop what was reviewed for the
  // old network and draw the screen again for the new one, so the network shown is always the one used (audit 3 Dec
  // 2026). The recipient and amount typed on Send stay; tokens picked for the old network do not.
  else if (area === 'local' && changes.network && !busy && view && app.dataset.screen !== 'approve') {
    const was = view.quote || view.q;
    const form = document.querySelector('form[data-form="send"], form[data-form="swap"]');
    if (form) {
      const fd = new FormData(form);
      if (form.dataset.form === 'send' && typeof fd.get('to') === 'string') view = { ...view, to: fd.get('to') };
      if (typeof fd.get('amount') === 'string') view = { ...view, amount: fd.get('amount') };
    }
    view = { ...view, quote: null, q: null, net: null, approvals: null, asset: '', from: '', ...(view.name === 'swap' ? { to: '' } : {}) };
    // an NFT or a token being added belongs to the old network: back to the home screen, as when the user switches
    if (['nft', 'addToken'].includes(view.name)) view = { name: 'home' };
    if (was) note = { kind: 'bad', text: 'The network changed while you were reviewing. Check the network and review again.' };
    if (view.name === 'approvals') go('approvals').catch(() => {});
    else render().catch(() => {});
  }
});

render().catch(fail);
