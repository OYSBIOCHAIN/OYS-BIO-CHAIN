import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyMessage, createPublicClient, http, parseEther, parseUnits, encodeFunctionData, erc20Abi, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { makeKeystore } from './make-keystore.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, '..', 'dist');
const SHOTS = process.argv[2] ? path.resolve(process.argv[2]) : null;
const SCALE = Number(process.env.SHOT_SCALE) || 1;
const DAPP = 'https://explorer-testnet.oys.bio';
const APP = 'https://app.oys.bio';
const RPC = 'https://testnet-rpc.oys.bio';
const TUSD = '0x1a1c6343038afcc526ff5a187e2b31d1e967e313';
const DEV_FUNDER = '0xE32B2217E513f18156F9E808EFE113D817C3f7Ff';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

const exe = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => fs.existsSync(p));
const port = 9700 + Math.floor(Math.random() * 80);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-wallet-e2e-'));
const browser = spawn(exe, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, `--load-extension=${DIST}`, `--disable-extensions-except=${DIST}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => []);

async function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result.result.value;
  };
  const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const s = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(s.result.data, 'base64')); };
  return { cdp, ev, shot, close: () => ws.close() };
}
async function open(url) {
  const t = await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' }).then((r) => r.json());
  const p = await attach(t.webSocketDebuggerUrl);
  await p.cdp('Page.enable'); await p.cdp('Runtime.enable');
  await p.cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 580, deviceScaleFactor: SCALE, mobile: false });
  await p.cdp('Page.navigate', { url });
  await sleep(2500);
  return p;
}

try {
  let sw;
  for (let i = 0; i < 60 && !sw; i++) {
    // The browser has service workers of its own built-in extensions too (more of them since Edge 158): ask each
    // one for its manifest name and take the wallet.
    for (const t of (await targets()).filter((x) => x.type === 'service_worker' && x.url.startsWith('chrome-extension://') && x.url.endsWith('/background.js'))) {
      if (sw) break;
      try {
        const w = await attach(t.webSocketDebuggerUrl);
        const name = await w.ev('chrome.runtime.getManifest().name').catch(() => null);
        w.close();
        if (name === 'OysBio Wallet') sw = t;
      } catch { /* target went away */ }
    }
    if (!sw) await sleep(300);
  }
  if (!sw) throw new Error('the extension did not load (service worker not found)');
  const extId = new URL(sw.url).host;
  check('extension loads in the browser', true, extId);

  const ui = await open(`chrome-extension://${extId}/popup.html`);
  const call = (action, args = {}) => ui.ev(`chrome.runtime.sendMessage({ type: 'oys-ui', action: ${JSON.stringify(action)}, args: ${JSON.stringify(args)} })`);
  // click an element as soon as it is on the screen: a screen is drawn after a message round trip to the background,
  // which on a busy machine can take longer than a fixed pause (the cause of the earlier "reading 'click'" stops)
  const tap = (sel, ms = 15000, click = true) => ui.ev(`new Promise((res) => { const end = Date.now() + ${ms}; const t = () => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) { if (${click}) el.click(); res(true); } else if (Date.now() > end) res(false); else setTimeout(t, 100); }; t(); })`);
  const seen = (sel, ms = 10000) => tap(sel, ms, false);
  const firstText = await ui.ev('document.body.innerText');
  check('welcome screen shows', firstText.includes('Create a new wallet'), firstText.includes('Create a new wallet') ? '' : `screen text: ${JSON.stringify(firstText.slice(0, 160))}; state: ${JSON.stringify(await call('state')).slice(0, 200)}`);
  await ui.shot('1-welcome');

  await ui.ev(`document.querySelector('[data-view="create"]').click()`);
  await sleep(300);
  await ui.ev(`(() => { document.getElementById('pw').value = 'e2e-password-1'; document.getElementById('pw2').value = 'e2e-password-1'; document.querySelector('form').requestSubmit(); })()`);
  await sleep(2500);
  const words = await ui.ev(`[...document.querySelectorAll('.words li')].map((li) => li.textContent).join(' ')`);
  check('create shows a 12-word recovery phrase', words.split(' ').length === 12);
  await ui.shot('2-backup');
  await ui.ev(`document.querySelector('[data-act="backup-done"]').click()`);
  await sleep(800);
  let st = await call('state');
  const address = st.accounts[0].address;
  check('wallet is unlocked with one account', st.unlocked && st.accounts.length === 1, address);
  const stored = await ui.ev(`chrome.storage.local.get(null).then((d) => JSON.stringify(d))`);
  check('disk storage holds no recovery phrase or key in clear', !words.split(' ').slice(0, 4).every((w) => stored.includes(w)) && /"ct":"/.test(stored));

  await call('setNetwork', { key: 'testnet' });
  await call('lock');
  check('lock hides the accounts', !(await call('state')).unlocked);
  const bad = await call('unlock', { password: 'wrong' });
  check('wrong password is refused', bad.error === 'Wrong password.');
  await call('unlock', { password: 'e2e-password-1' });
  check('right password unlocks', (await call('state')).unlocked);

  const drip = await fetch(`${DAPP}/api/faucet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) }).then((r) => r.json());
  const chain = createPublicClient({ transport: http(RPC) });
  let funded = false;
  if (drip.ok) { await chain.waitForTransactionReceipt({ hash: drip.txHash, timeout: 60000 }); funded = true; }
  else {
    try { execFileSync(process.execPath, [path.join(HERE, '..', '..', 'contracts', 'scripts', 'fund.mjs'), '--network', 'testnet', '--rpc', RPC, '--from', DEV_FUNDER, '--to', address, '--amount', '0.1'], { stdio: 'pipe' }); funded = true; } catch { funded = false; }
  }
  check('test account funded with 0.1 tOYS', funded, drip.ok ? 'faucet' : 'faucet already used today from this address; funded from the testnet DEV treasury');
  await ui.ev('location.reload()'); await sleep(2500);
  await sleep(2500);
  check('home shows the balance', /0\.1/.test(await ui.ev(`document.getElementById('bal')?.innerText || ''`)));
  check(`home shows a working Swap and Bridge, nothing marked Soon${process.env.E2E_STORE === '1' ? ' (store build)' : ''}`, (await ui.ev(`document.querySelectorAll('.action.soon').length === 0 && !!document.querySelector('.action[data-view="swap"]') && !!document.querySelector('.action[data-view="bridge"]')`)) === true);

  const dapp = await open(DAPP + '/');
  check('page gets the provider (window.oysbio, EIP-6963)', await dapp.ev(`new Promise((res) => { let hit = false; window.addEventListener('eip6963:announceProvider', (e) => { if (e.detail.info.rdns === 'bio.oys.wallet') hit = true; }); window.dispatchEvent(new Event('eip6963:requestProvider')); setTimeout(() => res(hit && !!window.oysbio && window.oysbio.isOysBio), 300); })`));
  check('eth_chainId answers the testnet', (await dapp.ev(`window.oysbio.request({ method: 'eth_chainId' })`)) === '0x110a6');
  check('eth_accounts is empty before connecting', (await dapp.ev(`window.oysbio.request({ method: 'eth_accounts' }).then((a) => a.length)`)) === 0);
  check('signing before connecting is refused (4100)', (await dapp.ev(`window.oysbio.request({ method: 'personal_sign', params: ['0x68656c6c6f', '${address}'] }).then(() => 0, (e) => e.code)`)) === 4100);
  check('eth_sign is not supported (4200)', (await dapp.ev(`window.oysbio.request({ method: 'eth_sign', params: ['${address}', '0x00'] }).then(() => 0, (e) => e.code)`)) === 4200);
  check('unknown chain is refused (4902)', (await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x539' }] }).then(() => 0, (e) => e.code)`)) === 4902);
  const pending = async (kind) => { for (let i = 0; i < 40; i++) { const s = await call('state'); const p = s.pending.find((x) => x.kind === kind); if (p) return p; await sleep(250); } return null; };

  // a site that is not connected never moves the wallet to another network by itself (audit 1 Dec 2026); since 0.7.1
  // it asks, and the user decides ("Add to wallet" on oys.bio ended in "not connected", decided 2 Dec 2026)
  await dapp.ev(`(window.__sw = window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] }).then(() => 0, (e) => e.code), 1)`);
  const askSwitch = await pending('switchChain');
  check('a site that is not connected asks before switching the network, and nothing moves until the user decides', !!askSwitch && askSwitch.payload.network === 'base' && (await call('state')).network.key === 'testnet');
  if (askSwitch) await call('resolve', { id: askSwitch.id, approve: false });
  check('a rejected switch leaves the network as it was (4001)', (await dapp.ev('window.__sw')) === 4001 && (await call('state')).network.key === 'testnet');
  await dapp.ev(`(window.__add = window.oysbio.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x110a5', chainName: 'OysBio Chain', nativeCurrency: { name: 'OYS', symbol: 'OYS', decimals: 18 }, rpcUrls: ['https://rpc.oys.bio'] }] }).then(() => 'ok', (e) => e.code), 1)`);
  const askAdd = await pending('switchChain');
  if (askAdd) await call('resolve', { id: askAdd.id, approve: true });
  check('"Add to wallet" for a network the wallet knows, approved: the wallet switches and the site still sees no address', (await dapp.ev('window.__add')) === 'ok' && (await call('state')).network.key === 'mainnet' && (await dapp.ev(`window.oysbio.request({ method: 'eth_accounts' }).then((a) => a.length)`)) === 0);
  await call('setNetwork', { key: 'testnet' });
  const approvalShot = async (name) => { const t = (await targets()).find((x) => x.type === 'page' && x.url.includes('popup.html?approve')); if (!t || !SHOTS) return; const a = await attach(t.webSocketDebuggerUrl); await a.cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 580, deviceScaleFactor: SCALE, mobile: false }); await sleep(1500); await a.shot(name); a.close(); };

  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_requestAccounts' }).then((a) => ({ a }), (e) => ({ code: e.code })), 1)`);
  let p = await pending('connect');
  check('connect request waits for approval', !!p && p.origin === DAPP);
  await call('resolve', { id: p.id, approve: false });
  check('rejecting returns 4001 to the site', (await dapp.ev('window.__r')).code === 4001);

  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_requestAccounts' }).then((a) => ({ a }), (e) => ({ code: e.code })), 1)`);
  p = await pending('connect');
  await approvalShot('4-approve-connect');
  await call('resolve', { id: p.id, approve: true });
  check('approving returns the account', ((await dapp.ev('window.__r')).a || [])[0] === address);
  // 0.5.0: Ethereum, its L2s and BNB Chain are built in, so a connected site can switch to them (and back)
  await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] })`);
  const onBase = await dapp.ev(`window.oysbio.request({ method: 'eth_chainId' })`);
  await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x110a6' }] })`);
  check('a connected site can switch the wallet to Base and back to OysBio Testnet', onBase === '0x2105' && (await call('state')).network.key === 'testnet', onBase);
  // Audit 3 Dec 2026: the wallet's own Send, Swap and Revoke are bound to the network the user reviewed. A connected site
  // switches the wallet to Base between the review and "Send": nothing is signed, and the wallet says why.
  const rq = await call('quote', { network: 'testnet', to: address, amount: '0.001' });
  await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] })`);
  const sneaky = await call('send', { network: 'testnet', to: address, amount: '0.001' });
  const sneakySwap = await call('swap', { network: 'testnet', toToken: '0x8c26420DC686bd3cc5fc721cf681A7D67E61Cc68', amount: '0.001' });
  const netThen = (await call('state')).network.key;
  await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x110a6' }] })`);
  check('Send reviewed on the testnet is refused once a site switched the wallet to Base: nothing is signed', rq.maxFee !== undefined && netThen === 'base' && /switched to/.test(sneaky.error || '') && !sneaky.hash && /switched to/.test(sneakySwap.error || '') && !sneakySwap.hash, sneaky.error || sneaky.hash);
  check('Send, Swap and Revoke without the reviewed network are refused', [await call('send', { to: address, amount: '0.001' }), await call('swap', { toToken: '0x8c26420DC686bd3cc5fc721cf681A7D67E61Cc68', amount: '0.001' }), await call('revoke', { kind: 'token', token: address, spender: address })].every((r) => /did not say which network/.test(r.error || '')));
  // the same in the popup, clicked like a user: Review, a site switches the wallet to Base, the review is dropped and
  // the popup says so; back on the testnet, Review and Send now send (audit 3 Dec 2026)
  {
    await ui.ev('location.reload()'); await sleep(2000);
    await tap('[data-act="send-asset"]');
    await tap('form[data-form="send"]', 15000, false);
    await ui.ev(`(() => { document.getElementById('to').value = '${address}'; document.getElementById('am').value = '0.001'; return true; })()`);
    const submitSend = () => ui.ev(`(() => { const b = document.querySelector('form[data-form="send"] button[type="submit"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
    const waitUi = (expr, ms = 20000) => ui.ev(`new Promise((res) => { const end = Date.now() + ${ms}; const t = () => { let ok = false; try { ok = ${expr}; } catch {} if (ok) res(true); else if (Date.now() > end) res(false); else setTimeout(t, 250); }; t(); })`);
    await submitSend();
    const reviewed = await waitUi(`/Send now/.test(document.querySelector('form[data-form="send"] button[type="submit"]')?.textContent || '')`);
    await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] })`);
    const dropped = await waitUi(`/network changed while you were reviewing/.test(document.querySelector('.note.bad')?.textContent || '') && /Review/.test(document.querySelector('form[data-form="send"] button[type="submit"]')?.textContent || '') && !/Send now/.test(document.querySelector('form[data-form="send"] button[type="submit"]')?.textContent || '')`);
    check('popup Send: a site switching the network during the review drops the review and says so', reviewed && dropped);
    await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x110a6' }] })`);
    await sleep(800);
    const n0 = await chain.getTransactionCount({ address, blockTag: 'pending' });
    // back on the testnet the screen is still Send (to and amount kept): Review, then Send now
    await ui.ev(`(() => { const t = document.getElementById('to'); const a = document.getElementById('am'); if (t && !t.value) t.value = '${address}'; if (a && !a.value) a.value = '0.001'; return true; })()`);
    await submitSend();
    const again = await waitUi(`/Send now/.test(document.querySelector('form[data-form="send"] button[type="submit"]')?.textContent || '')`);
    await submitSend();
    const sent = await waitUi(`/Sent\\. Transaction/.test(document.querySelector('.note.ok')?.textContent || '')`, 30000);
    let n1 = 0;
    for (let k = 0; k < 40 && n1 <= n0; k++) { await sleep(1500); n1 = await chain.getTransactionCount({ address }); }
    check('popup Send on the reviewed network sends (Review, Send now) and the transaction is mined', again && sent && n1 > n0, `pending nonce before ${n0}, mined nonce after ${n1}`);
  }
  // A request stays on the network it was made on (seventh audit pass, 1 Dec 2026, OYS-217): a connected site asks for
  // a payment on the testnet, then switches the wallet to Base while the confirmation is open. Confirming must not send
  // it on Base. (The test account holds nothing on Base, so before the fix the attempt only failed there for lack of
  // funds: nothing can be lost.)
  await dapp.ev(`(window.__tx = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '0x000000000000000000000000000000000000dEaD', value: '0x1' }] }).then((h) => ({ h }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('tx');
  const reqNet = p && p.payload ? p.payload.network : null;
  await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x2105' }] })`);
  let shownAfter = null;
  const at = (await targets()).find((x) => x.type === 'page' && x.url.includes('popup.html?approve'));
  if (at) {
    const a = await attach(at.webSocketDebuggerUrl);
    await sleep(1500);
    shownAfter = await a.ev(`({ moved: !!document.getElementById('moved'), locked: !!document.querySelector('[data-approve="1"]')?.disabled, network: [...document.querySelectorAll('.kv dt')].find((d) => d.textContent === 'Network')?.nextElementSibling?.textContent || '' })`);
    if (SHOTS) { await a.cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 580, deviceScaleFactor: SCALE, mobile: false }); await sleep(600); await a.shot('5b-approve-network-moved'); }
    a.close();
  }
  check('the open confirmation says the wallet moved, keeps the request\'s network and locks Confirm', !!shownAfter && shownAfter.moved && shownAfter.locked && shownAfter.network === 'OysBio Chain Testnet', JSON.stringify(shownAfter));
  const raced = await call('resolve', { id: p.id, approve: true });
  const racedTx = await dapp.ev('window.__tx');
  await dapp.ev(`window.oysbio.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x110a6' }] })`);
  check('a payment asked on the testnet is not sent after a site switches the wallet to Base', reqNet === 'testnet' && !racedTx.h && /changed network/i.test(`${racedTx.m || ''} ${raced.error || ''}`), JSON.stringify({ reqNet, racedTx, raced }));
  const wrongChain = await dapp.ev(`Promise.race([window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '0x000000000000000000000000000000000000dEaD', value: '0x1', chainId: '0x2105' }] }).then(() => 0, (e) => e.code), new Promise((r) => setTimeout(() => r('asked the user'), 4000))])`);
  for (const x of (await call('state')).pending.filter((q) => q.kind === 'tx')) await call('resolve', { id: x.id, approve: false });
  check('a transaction for another chain than the wallet is on is refused (-32602)', wrongChain === -32602, String(wrongChain));
  // The faucet is one of the apps on app.oys.bio (since 27 November 2026), which opens only with a connected
  // wallet: press its "Connect wallet", approve in the wallet, then open the testnet faucet there.
  await dapp.cdp('Page.navigate', { url: APP + '/testnet/' });
  await sleep(4000);
  const gate = await dapp.ev(`new Promise((res) => { const end = Date.now() + 15000; const t = () => { const b = [...document.querySelectorAll('[data-test="gate"] [data-test="wallet-option"]')].find((x) => /OysBio Wallet/.test(x.textContent)) || document.querySelector('[data-test="gate"] [data-test="connect"]'); if (b) { b.click(); res(true); } else if (Date.now() > end) res(false); else setTimeout(t, 300); }; t(); })`);
  const pa = gate ? await pending('connect') : null;
  if (pa) await call('resolve', { id: pa.id, approve: true });
  check('app.oys.bio opens after connecting OysBio Wallet at its gate', !!pa && pa.origin === APP, pa ? pa.origin : gate ? 'no connect request reached the wallet' : 'the gate does not list OysBio Wallet');
  await sleep(1500);
  await dapp.cdp('Page.navigate', { url: APP + '/testnet/faucet' });
  await sleep(4000);
  // The address field is cleared first (the page may fill it on load), then "Use my wallet" must fill
  // it again; any error toast is caught while it is on screen.
  const used = await dapp.ev(`new Promise((res) => {
    const end = Date.now() + 15000;
    const t = () => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('Use my wallet'));
      const input = document.querySelector('.fc-row input');
      if (!b || !input) return Date.now() > end ? res({ value: '', toast: 'no button' }) : setTimeout(t, 300);
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => {
        b.click();
        let toast = '';
        const stop = Date.now() + 5000;
        const poll = () => {
          const m = document.body.innerText.match(/not extensible|Cannot add property[^\\n]*|cancelled[^\\n]*/);
          if (m) toast = m[0];
          if (input.value || toast || Date.now() > stop) return res({ value: input.value, toast });
          setTimeout(poll, 100);
        };
        poll();
      }, 300);
    };
    t();
  })`);
  check('the faucet page on app.oys.bio fills the address from OysBio Wallet (frozen provider, "Use my wallet")', used.value.toLowerCase() === address.toLowerCase() && !used.toast, used.toast || used.value);
  await dapp.cdp('Page.navigate', { url: DAPP + '/' });
  await sleep(2500);

  // "Sign in" on the explorer: the wallet must show the readable sign-in text, and the explorer must accept the signature.
  await dapp.ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Sign in'); if (b) b.click(); return !!b; })()`);
  p = await pending('sign');
  const siwe = (p && p.payload && p.payload.text) || '';
  check('explorer sign-in shows its text in the wallet, not raw bytes', siwe.startsWith(`${new URL(DAPP).host} wants you to sign in with your Ethereum account:`) && siwe.toLowerCase().includes(address.toLowerCase()), siwe.split('\n')[0] || JSON.stringify(p && p.payload).slice(0, 120));
  if (p) await call('resolve', { id: p.id, approve: true });
  let me = null;
  for (let i = 0; i < 20 && !(me && me.address); i++) { await sleep(500); me = await dapp.ev(`fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json())`); }
  check('the explorer accepts the wallet signature and signs the user in', !!me && String(me.address).toLowerCase() === address.toLowerCase(), JSON.stringify(me));

  // Plain-text personal_sign, in both parameter orders, as many sites send it.
  for (const [label, params] of [['message first', `['hallo oys', '${address}']`], ['address first', `['${address}', 'hallo oys']`]]) {
    await dapp.ev(`(window.__r = window.oysbio.request({ method: 'personal_sign', params: ${params} }).then((s) => ({ s }), (e) => ({ code: e.code, m: e.message })), 1)`);
    p = await pending('sign');
    const shown = p && p.payload.text;
    if (p) await call('resolve', { id: p.id, approve: true });
    const s = (await dapp.ev('window.__r')).s;
    check(`plain-text personal_sign (${label}) shows the text and signs it`, shown === 'hallo oys' && !!s && (await verifyMessage({ address, message: 'hallo oys', signature: s })), shown);
  }

  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'personal_sign', params: ['0x68656c6c6f206f7973', '${address}'] }).then((s) => ({ s }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('sign');
  check('message shown to the user as text', !!p && p.payload.text === 'hello oys');
  await call('resolve', { id: p.id, approve: true });
  const sig = (await dapp.ev('window.__r')).s;
  check('personal_sign signature is valid', !!sig && (await verifyMessage({ address, message: 'hello oys', signature: sig })));

  // the approval window (audit 3 Dec 2026): Confirm stays off for a second, the account is shown, and a message with a
  // right-to-left override shows the hidden character and a warning
  {
    await dapp.ev(`(window.__r = window.oysbio.request({ method: 'personal_sign', params: ['pay \u202Eredro\u202C now', '${address}'] }).then((s) => ({ s }), (e) => ({ code: e.code, m: e.message })), 1)`);
    p = await pending('sign');
    let first = null, later = null;
    const shown = new Map();
    // a window that is closing may never answer: give up on it after a few seconds
    const within = (pr, ms = 4000) => Promise.race([pr.catch(() => null), sleep(ms).then(() => null)]);
    // the window that shows this request (by its id): an earlier window may still be closing for a moment
    for (let i = 0; i < 40 && !first && p; i++) {
      for (const t of (await targets()).filter((x) => x.type === 'page' && x.url.includes('popup.html?approve'))) {
        if (first) break;
        const a = await within(attach(t.webSocketDebuggerUrl));
        if (!a) continue;
        const r = await within(a.ev(`({ id: document.querySelector('[data-approve="1"]')?.dataset.id || null, text: document.querySelector('pre.msg')?.textContent || '' })`));
        if (r) shown.set(t.id, r);
        if (r && r.id === p.id) {
          first = await a.ev(`new Promise((res) => { const b = document.querySelector('[data-approve="1"]'); window.dispatchEvent(new Event('focus')); b.click(); res({ off: b.disabled, text: document.querySelector('pre.msg')?.textContent || '', warn: /invisible characters/.test(document.body.innerText), account: [...document.querySelectorAll('.kv dt')].some((d) => d.textContent === 'Account') }); })`);
          await sleep(1400);
          later = await a.ev(`({ off: document.querySelector('[data-approve="1"]')?.disabled })`);
        }
        a.close();
      }
      if (!first) await sleep(250);
    }
    // no window is left showing a request that was already answered (it would offer a Confirm that does nothing)
    const left = [];
    for (const t of (await targets()).filter((x) => x.type === 'page' && x.url.includes('popup.html?approve'))) {
      const a = await within(attach(t.webSocketDebuggerUrl));
      if (!a) continue;
      const r = await within(a.ev(`({ id: document.querySelector('[data-approve="1"]')?.dataset.id || null, text: document.querySelector('pre.msg')?.textContent || '' })`));
      a.close();
      if (r && r.id && (!p || r.id !== p.id)) left.push(r.text);
    }
    check('no approval window is left showing a request that was already answered', left.length === 0, JSON.stringify({ left, seen: [...shown.values()].map((x) => x.text) }));
    const stillWaiting = (await call('state')).pending.some((x) => p && x.id === p.id);
    check('approval window: Confirm is off for a second after the window gets focus (a click then does nothing), then on', !!first && first.off === true && stillWaiting && !!later && later.off === false, JSON.stringify({ first, later, stillWaiting }));
    check('message screen shows the signing account and makes a right-to-left override visible, with a warning', !!first && first.account && first.warn && first.text.includes('[U+202E]'), first && first.text);
    if (p) await call('resolve', { id: p.id, approve: false });
    await dapp.ev('window.__r');
    // a message for another account than the selected one is refused when asked (the wallet is unlocked)
    check('personal_sign for another account is refused (4100)', (await dapp.ev(`window.oysbio.request({ method: 'personal_sign', params: ['0x68656c6c6f', '0x000000000000000000000000000000000000dEaD'] }).then(() => 0, (e) => e.code)`)) === 4100);
    // the page that asked is gone (the tab moved to another page): its waiting request is dropped, nothing reaches the new page
    await dapp.ev(`(window.oysbio.request({ method: 'personal_sign', params: ['0x6c65667420626568696e64', '${address}'] }).catch(() => 0), 1)`);
    const before = await pending('sign');
    await dapp.cdp('Page.navigate', { url: DAPP + '/blocks' });
    await sleep(3000);
    const after = (await call('state')).pending.filter((x) => x.kind === 'sign');
    check('a request whose page is gone is dropped when the tab shows a new page', !!before && after.length === 0, `waiting before ${before ? 1 : 0}, after ${after.length}`);
    await dapp.cdp('Page.navigate', { url: DAPP + '/' });
    await sleep(2500);
  }

  const typed = JSON.stringify({ domain: { name: 'E2E', version: '1', chainId: 1 }, types: { EIP712Domain: [], T: [{ name: 'x', type: 'uint256' }] }, primaryType: 'T', message: { x: 1 } });
  check('typed data for another chain is refused', (await dapp.ev(`window.oysbio.request({ method: 'eth_signTypedData_v4', params: ['${address}', ${JSON.stringify(typed)}] }).then(() => 0, (e) => e.code)`)) === -32602);

  const to = '0x000000000000000000000000000000000000dEaD';
  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '${to}', value: '0x${parseEther('0.01').toString(16)}' }] }).then((h) => ({ h }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('tx');
  check('transaction waits for approval', !!p);
  await approvalShot('5-approve-tx');
  const pv = await call('preview', { id: p.id });
  check('fee preview is shown', !!pv.quote && pv.quote.enough === true, pv.quote ? `${pv.quote.maxFee} tOYS` : pv.quoteError);
  await call('resolve', { id: p.id, approve: true });
  const sent = await dapp.ev('window.__r');
  let ok = false;
  if (sent.h) { const r = await chain.waitForTransactionReceipt({ hash: sent.h, timeout: 60000 }); ok = r.status === 'success' && (await chain.getBalance({ address: to })) >= parseEther('0.01'); }
  check('approved transaction is mined on the testnet', ok, sent.h || sent.m);

  const mint = encodeFunctionData({ abi: parseAbi(['function mint(address to, uint256 amount)']), functionName: 'mint', args: [address, parseUnits('250', 6)] });
  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '${TUSD}', data: '${mint}' }] }).then((h) => ({ h }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('tx');
  await call('resolve', { id: p.id, approve: true });
  const minted = await dapp.ev('window.__r');
  if (minted.h) await chain.waitForTransactionReceipt({ hash: minted.h, timeout: 60000 });
  check('contract call from a site works (mint test token)', !!minted.h, minted.h || minted.m);

  const approveData = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [to, 2n ** 256n - 1n] });
  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '${TUSD}', data: '${approveData}' }] }).then((h) => ({ h }), (e) => ({ code: e.code })), 1)`);
  p = await pending('tx');
  const warn = await call('preview', { id: p.id });
  check('unlimited token approval is recognised and flagged', !!warn.describe && warn.describe.action === 'approve' && warn.describe.unlimited === true && warn.describe.token.symbol === 'tUSD');
  await approvalShot('6-approve-unlimited');
  await call('resolve', { id: p.id, approve: false });
  await dapp.ev('window.__r');

  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address: '${TUSD}', symbol: 'tUSD', decimals: 6 } } }).then((x) => ({ x }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('watch');
  check('wallet_watchAsset asks before adding a token', !!p && p.payload.token.symbol === 'tUSD');
  await call('resolve', { id: p.id, approve: true });
  check('token added after approval', (await dapp.ev('window.__r')).x === true);

  let pfo = null;
  for (let i = 0; i < 12; i++) { pfo = await call('portfolio'); if (pfo.tokens && pfo.tokens.some((t) => t.symbol === 'tUSD' && BigInt(t.balance) >= parseUnits('250', 6))) break; await sleep(1500); }
  const tusd = (pfo.tokens || []).find((t) => t.symbol === 'tUSD');
  check('token balance appears in the wallet', !!tusd && BigInt(tusd.balance) >= parseUnits('250', 6), tusd ? `${Number(tusd.balance) / 1e6} tUSD` : 'missing');
  const ts = await call('send', { network: 'testnet', to, amount: '12.5', token: TUSD });
  let tokOk = false;
  if (ts.hash) { await chain.waitForTransactionReceipt({ hash: ts.hash, timeout: 60000 }); tokOk = (await chain.readContract({ address: TUSD, abi: erc20Abi, functionName: 'balanceOf', args: [to] })) >= parseUnits('12.5', 6); }
  check('sending a token from the wallet works', tokOk, ts.hash || ts.error);
  check('bad token amount is refused', (await call('send', { network: 'testnet', to, amount: 'abc', token: TUSD })).error?.includes('number') === true);

  const items = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'contracts', 'artifacts', 'Items1155.json'), 'utf8'));
  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', data: '${items.bytecode}' }] }).then((h) => ({ h }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('tx');
  await call('resolve', { id: p.id, approve: true });
  const dep = await dapp.ev('window.__r');
  const depRc = dep.h ? await chain.waitForTransactionReceipt({ hash: dep.h, timeout: 90000 }) : null;
  const coll = depRc && depRc.contractAddress;
  check('a site can deploy a contract through the wallet (ERC-1155 test collection)', !!coll, coll || dep.m);
  const i1155 = parseAbi(['function mint(address to, uint256 id, uint256 v)', 'function balanceOf(address account, uint256 id) view returns (uint256)']);
  const mintItems = encodeFunctionData({ abi: i1155, functionName: 'mint', args: [address, 7n, 5n] });
  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '${coll}', data: '${mintItems}' }] }).then((h) => ({ h }), (e) => ({ code: e.code, m: e.message })), 1)`);
  p = await pending('tx');
  await call('resolve', { id: p.id, approve: true });
  const mi = await dapp.ev('window.__r');
  if (mi.h) await chain.waitForTransactionReceipt({ hash: mi.h, timeout: 60000 });
  let held1155 = null;
  for (let i = 0; i < 20 && !held1155; i++) { const pp = await call('portfolio'); held1155 = (pp.nfts || []).find((x) => x.token.toLowerCase() === String(coll).toLowerCase() && x.tokenId === '7'); if (!held1155) await sleep(1500); }
  check('ERC-1155 items appear with their on-chain amount', !!held1155 && held1155.kind === 'ERC-1155' && held1155.amount === '5', held1155 ? `${held1155.amount} of id 7` : 'missing');
  const md = await call('nftMedia', { token: coll, tokenId: '7', kind: 'ERC-1155' });
  check('NFT media: metadata on a host that does not exist gives no picture, only a link', md.image === null && /^https:\/\/example\.invalid\/0{63}7\.json$/.test(md.metadataUrl || ''), md.metadataUrl || JSON.stringify(md));
  const testNft = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'chain', 'testnet', 'contracts.json'), 'utf8')).testNfts?.ItemsWithUri?.address;
  if (testNft) {
    const m = {};
    for (const id of ['1', '2', '3', '4']) m[id] = await call('nftMedia', { token: testNft, tokenId: id, kind: 'ERC-721' });
    check('NFT pictures stored outside the chain come through the explorer (SVG on oys.bio, PNG on the explorer)', /^data:image\/svg\+xml;base64,/.test(m[1].image || '') && /^data:image\/png;base64,/.test(m[2].image || '') && m[1].via === 'explorer' && m[1].name === 'OysBio test item #1', `${(m[1].image || '').length} and ${(m[2].image || '').length} characters`);
    check('a picture on a private address or an oversized non-picture is not shown', m[3].image == null && /private or reserved/.test(m[3].problem || '') && m[4].image == null && /larger than/.test(m[4].problem || ''), `${m[3].problem} / ${m[4].problem}`);
  } else check('test NFT collection is deployed (contracts/scripts/deploy-test-nft.mjs)', false);
  check('sending more ERC-1155 items than held is refused', /You hold 5 of this item/.test((await call('send', { network: 'testnet', to, nft: coll, tokenId: '7', kind: 'ERC-1155', amount: '9' })).error || ''));
  const s1155 = await call('send', { network: 'testnet', to, nft: coll, tokenId: '7', kind: 'ERC-1155', amount: '2' });
  let ok1155 = false;
  if (s1155.hash) { await chain.waitForTransactionReceipt({ hash: s1155.hash, timeout: 60000 }); ok1155 = (await chain.readContract({ address: coll, abi: i1155, functionName: 'balanceOf', args: [to, 7n] })) === 2n && (await chain.readContract({ address: coll, abi: i1155, functionName: 'balanceOf', args: [address, 7n] })) === 3n; }
  check('sending 2 of 5 ERC-1155 items from the wallet works', ok1155, s1155.hash || s1155.error);
  await ui.ev('location.reload()'); await sleep(2500);
  await tap('[data-tab="nfts"]'); await sleep(1500);
  await tap('[data-act="nft"]'); await sleep(1500);
  check('the NFT screen asks how many ERC-1155 items to send', await ui.ev(`!!document.getElementById('am') && /you hold 3/i.test(document.body.innerText)`));
  await ui.shot('10-nft-1155');
  await tap('.with-chip .chip'); await sleep(500);
  check('Max on the NFT screen fills the number of items held', (await ui.ev(`document.getElementById('am')?.value || ''`)) === '3');
  await tap('[data-view="home"]'); await sleep(600);
  await tap('[data-view="receive"]'); await sleep(800);
  check('receive shows a QR code of the address', await ui.ev(`(() => { const p = document.querySelector('svg.qr path'); return !!p && p.getAttribute('d').length > 500 && document.body.innerText.includes('${address}'); })()`));
  await ui.shot('11-receive-qr');

  // Amount shortcuts on the Send screen (0.3.3): 25%, 50%, 75% and Max of the chosen asset
  await tap('[data-view="home"]'); await sleep(700);
  await tap('.action[data-act="send-asset"]'); await sleep(900);
  const amField = () => ui.ev(`document.getElementById('am')?.value || ''`);
  await ui.ev(`(() => { document.getElementById('to').value = '${to}'; })()`);
  const sp = await call('spendable', { to });
  await tap('.chip[data-pct="100"]'); await sleep(2500);
  const maxAmt = await amField();
  const maxQ = /^\d+(\.\d+)?$/.test(maxAmt) ? await call('quote', { network: 'testnet', to, amount: maxAmt }) : {};
  check('Send: Max fills the coin balance less a fee reserve, and that amount passes the fee check',
    !!sp.balance && /^\d+(\.\d+)?$/.test(maxAmt) && parseEther(maxAmt) < BigInt(sp.balance) && parseEther(maxAmt) >= BigInt(sp.balance) - 2n * BigInt(sp.reserve) && BigInt(sp.reserve) > 0n && maxQ.enough === true,
    `${maxAmt} of ${sp.balance} wei, reserve ${sp.reserve} wei`);
  check('Send: the address typed before tapping Max is still there, with a line about the fee', (await ui.ev(`document.getElementById('to').value`)) === to && /for the fee/.test(await ui.ev(`document.getElementById('am-hint')?.innerText || ''`)));
  await ui.shot('12-send-max');
  await tap('.chip[data-pct="50"]'); await sleep(2500);
  const half = await amField();
  check('Send: 50% fills half of the coin balance', /^\d+(\.\d+)?$/.test(half) && parseEther(half) === BigInt(sp.balance) / 2n, half);
  await ui.ev(`(() => { const s = document.getElementById('as'); const o = [...s.options].find((x) => x.textContent.trim().startsWith('tUSD ·')); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } })()`);
  await sleep(300);
  await tap('.chip[data-pct="100"]'); await sleep(1500);
  const tokMax = await amField();
  const tusdNow = ((await call('portfolio')).tokens || []).find((t) => t.symbol === 'tUSD');
  check('Send: Max on a token fills the whole token balance', !!tusdNow && BigInt(tusdNow.balance) > 0n && /^\d+(\.\d+)?$/.test(tokMax) && parseUnits(tokMax, 6) === BigInt(tusdNow.balance), `${tokMax} tUSD`);
  await tap('.chip[data-pct="25"]'); await sleep(1500);
  const tokQuarter = await amField();
  check('Send: 25% on a token fills a quarter of the token balance', !!tusdNow && /^\d+(\.\d+)?$/.test(tokQuarter) && parseUnits(tokQuarter, 6) === BigInt(tusdNow.balance) / 4n, `${tokQuarter} tUSD`);
  await ui.shot('13-send-token-quarter');
  await tap('[data-view="home"]'); await sleep(600);

  // Swap through OysBio DeFi (0.4.0): coin -> token, then token -> coin with an approval of exactly the amount
  {
    const reg = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'chain', 'testnet', 'contracts.json'), 'utf8'));
    const TUSDC = reg.testTokens.TUSDC.address;
    const ROUTER = reg.swap.router;
    const usdcOf = () => chain.readContract({ address: TUSDC, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
    await tap('.action[data-view="swap"]');
    await ui.ev(`new Promise((res) => { const end = Date.now() + 20000; const t = () => { const s = document.getElementById('stt'); if (s && s.options.length > 2) res(true); else if (Date.now() > end) res(false); else setTimeout(t, 250); }; t(); })`);
    const pick = (id, value) => ui.ev(`(() => { const s = document.getElementById('${id}'); const o = [...s.options].find((x) => x.value.toLowerCase() === '${value}'.toLowerCase()); s.value = o ? o.value : '__none__'; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
    const typeAmount = (v) => ui.ev(`(() => { const i = document.getElementById('am'); i.value = '${v}'; return true; })()`);
    const submit = () => ui.ev(`(() => { const b = document.querySelector('form[data-form="swap"] button[type="submit"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
    const waitFor = (expr, ms = 30000) => ui.ev(`new Promise((res) => { const end = Date.now() + ${ms}; const t = () => { let ok = false; try { ok = ${expr}; } catch {} if (ok) res(true); else if (Date.now() > end) res(false); else setTimeout(t, 300); }; t(); })`);
    await pick('sf', ''); await sleep(300);
    await pick('stt', TUSDC); await sleep(300);
    await typeAmount('0.02');
    await submit();
    const quoted = await waitFor(`!!document.getElementById('swap-quote')`);
    const qText = await ui.ev(`document.getElementById('swap-quote')?.innerText || ''`);
    check('Swap: the router quotes tOYS -> tUSDC with the route, the impact and the fee split', quoted && /tOYS → tUSDC/.test(qText) && /0\.05% to Treasury/.test(qText), qText.replace(/\s+/g, ' ').slice(0, 160));
    await ui.shot('14-swap-quote');
    const u0 = await usdcOf();
    await submit();
    const done1 = await waitFor(`/Swapped/.test(document.querySelector('.note')?.innerText || '')`, 90000);
    const u1 = await usdcOf();
    check('Swap: 0.02 tOYS swapped for tUSDC from the wallet, on chain', done1 && u1 > u0, `${Number(u1 - u0) / 1e6} tUSDC; ${await ui.ev(`document.querySelector('.note')?.innerText || ''`)}`);
    // back: tUSDC -> tOYS needs an approval; the wallet approves exactly the amount, so nothing stays approved
    await tap('.action[data-view="swap"]');
    await ui.ev(`new Promise((res) => { const end = Date.now() + 20000; const t = () => { const s = document.getElementById('stt'); if (s && s.options.length > 2) res(true); else if (Date.now() > end) res(false); else setTimeout(t, 250); }; t(); })`);
    await pick('sf', TUSDC); await sleep(300);
    await pick('stt', ''); await sleep(300);
    const back = (Number(u1 - u0) / 2 / 1e6).toFixed(6);
    await typeAmount(back);
    await submit();
    await waitFor(`!!document.getElementById('swap-quote')`);
    const needs = await ui.ev(`document.querySelector('form[data-form="swap"] button[type="submit"]')?.innerText || ''`);
    check('Swap: selling a token asks to approve first', /Approve and swap/.test(needs), needs);
    const coin0 = await chain.getBalance({ address });
    await submit();
    const done2 = await waitFor(`/Swapped/.test(document.querySelector('.note')?.innerText || '')`, 120000);
    const left = await chain.readContract({ address: TUSDC, abi: erc20Abi, functionName: 'allowance', args: [address, ROUTER] });
    check('Swap: tUSDC sold for tOYS with an approval of exactly the amount (nothing left approved)', done2 && left === 0n && (await usdcOf()) < u1, `allowance left ${left}`);
    check('Swap: the coin came back to the wallet', (await chain.getBalance({ address })) > coin0 - 10n ** 15n);
    // wrap and unwrap: the coin and WOYS, one to one, through the WOYS contract itself
    const WOYS = reg.swap.woys;
    const woysOf = () => chain.readContract({ address: WOYS, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
    const wq = await call('swapQuote', { network: 'testnet', toToken: WOYS, amount: '0.001' });
    const w1 = await call('swap', { network: 'testnet', toToken: WOYS, amount: '0.001' });
    const wrapped = await woysOf();
    const w2 = await call('swap', { network: 'testnet', fromToken: WOYS, amount: '0.001' });
    check('Swap: the coin wraps into WOYS one to one and unwraps again', wq.kind === 'wrap' && wq.amountOut === '1000000000000000' && !!w1.hash && wrapped === 10n ** 15n && !!w2.hash && (await woysOf()) === 0n, w1.error || w2.error || '');
    const tooMuch = await call('swapQuote', { network: 'testnet', toToken: TUSDC, amount: '999999999' });
    check('Swap: an amount far larger than the pool is refused before anything is sent (price impact above 15%)', tooMuch.impact > 0.15 && /price impact is above 15%/.test((await call('swap', { network: 'testnet', toToken: TUSDC, amount: '999999999' })).error || ''));
    // Mainnet, read-only: the wallet accepts the contracts the Mainnet explorer names (they are the built-in ones)
    const mainReg = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'chain', 'mainnet', 'contracts.json'), 'utf8'));
    await call('setNetwork', { key: 'mainnet' });
    const mi = await call('swapInfo');
    const mq = mainReg.swap ? await call('swapQuote', { network: 'mainnet', toToken: mainReg.swap.woys, amount: '1' }) : {};
    await call('setNetwork', { key: 'testnet' });
    check('Mainnet (read-only): the wallet accepts the OysBio DeFi contracts of the Mainnet explorer and quotes a wrap', mi.enabled === true && (mi.tokens || []).some((t) => t.symbol === 'WOYS') && mq.kind === 'wrap' && mq.amountOut === '1000000000000000000', mi.error || mi.reason || mq.error || '');
    await tap('[data-view="home"]'); await sleep(600);
    // Private bridge (0.4.1): read from the explorer, opens the OysBio app; the wallet itself sends nothing
    await tap('.action[data-view="bridge"]');
    const shown = await waitFor(`!!document.getElementById('private-info')`, 20000);
    const pText = await ui.ev(`document.getElementById('private-info')?.innerText || ''`);
    const href = await ui.ev(`document.getElementById('private-open')?.getAttribute('href') || ''`);
    check('Bridge: the private bridge screen shows the testnet status, Sepolia and the fee, and opens app.oys.bio/testnet/private', shown && /Open/.test(pText) && /Sepolia/.test(pText) && /%/.test(pText) && href === 'https://app.oys.bio/testnet/private?tab=bridge', `${pText.replace(/\s+/g, ' ').slice(0, 160)} | ${href}`);
    await ui.shot('15-private-bridge');
    await tap('[data-view="home"]'); await sleep(600);
  }

  await dapp.ev(`(window.__r = window.oysbio.request({ method: 'eth_sendTransaction', params: [{ from: '${address}', to: '${TUSD}', data: '${approveData}' }] }).then((h) => ({ h }), (e) => ({ code: e.code })), 1)`);
  p = await pending('tx');
  await call('resolve', { id: p.id, approve: true });
  const appr = await dapp.ev('window.__r');
  if (appr.h) await chain.waitForTransactionReceipt({ hash: appr.h, timeout: 60000 });
  let perms = await call('approvals');
  const perm = (perms.list || []).find((x) => x.symbol === 'tUSD' && x.spender.toLowerCase() === to.toLowerCase());
  check('permissions list shows the unlimited approval', !!perm && perm.unlimited === true, perms.scanned ? 'found by scanning the chain' : 'from the wallet record');
  check('permissions come from a full scan through the explorer (chain longer than the 5,000-block RPC limit)', perms.scanned === true && perms.source === 'explorer', `${perms.source}, scanned ${perms.scanned}`);
  await tap('[data-view="settings"]'); await seen('#locktimer'); await sleep(900);
  await ui.shot('8-settings');
  check('settings show the lock countdown', /Locks in \d+:\d\d/.test(await ui.ev(`document.getElementById('locktimer')?.innerText || ''`)));
  await tap('[data-view="approvals"]'); await sleep(3500);
  await ui.shot('9-permissions');
  const rv = await call('revoke', { network: 'testnet', kind: perm.kind, token: perm.token, spender: perm.spender });
  if (rv.hash) await chain.waitForTransactionReceipt({ hash: rv.hash, timeout: 60000 });
  perms = await call('approvals');
  check('revoke removes the permission on chain', !!rv.hash && !(perms.list || []).some((x) => x.symbol === 'tUSD') && (await chain.readContract({ address: TUSD, abi: erc20Abi, functionName: 'allowance', args: [address, to] })) === 0n);

  await call('setAutoLock', { minutes: 5 });
  check('auto-lock time can be changed', (await call('state')).autoLock === 5 && (await call('setAutoLock', { minutes: 7 })).error === 'Unknown lock time.');
  check('change password refuses a wrong current password', (await call('changePassword', { current: 'nope', next: 'another-pass-2' })).error === 'Wrong password.');
  await call('changePassword', { current: 'e2e-password-1', next: 'another-pass-2' });
  await call('lock');
  check('old password no longer works, new one does', (await call('unlock', { password: 'e2e-password-1' })).error === 'Wrong password.' && (await call('unlock', { password: 'another-pass-2' })).ok === true);
  await ui.ev('location.reload()'); await sleep(2500);

  const w = await call('send', { network: 'testnet', to, amount: '0.005' });
  check('send from the wallet itself works', !!w.hash && (await chain.waitForTransactionReceipt({ hash: w.hash, timeout: 60000 })).status === 'success', w.hash || w.error);
  st = await call('state');
  check('wallet keeps its own list of sent transactions', st.activity.length >= 6);
  let feedRows = null;
  for (let i = 0; i < 12; i++) { const fr = await call('activityFeed'); feedRows = fr.rows; if (feedRows && feedRows.some((x) => x.kind === 'token') && feedRows.some((x) => x.kind === 'tx')) break; await sleep(1500); }
  check('history from the explorer shows coin and token movements, in and out', !!feedRows && feedRows.some((x) => x.kind === 'token' && x.symbol === 'tUSD') && feedRows.some((x) => x.kind === 'tx' && x.to && x.to.toLowerCase() === address.toLowerCase()), feedRows ? `${feedRows.length} rows` : 'no rows');
  await ui.ev('location.reload()'); await sleep(4500);
  await ui.shot('3-home-tokens');
  await tap('[data-tab="activity"]'); await sleep(2500);
  await ui.shot('7-activity');
  check('activity tab renders rows', (await ui.ev(`document.querySelectorAll('#list a.item').length`)) >= 3);

  // Other networks (0.5.0): Ethereum, L2s and BNB Chain read straight through their RPC from the extension (CSP and
  // CORS included), networks added by a site or by hand, and RPCs the user changes
  {
    const reads = {};
    for (const key of ['ethereum', 'base', 'arbitrum', 'optimism', 'bsc', 'robinhood']) {
      await call('setNetwork', { key });
      const r = await call('portfolio');
      reads[key] = r.error ? r.error : r.balance === '0' && r.indexed === false ? 'ok' : JSON.stringify(r).slice(0, 80);
    }
    check('each built-in network (Ethereum, Base, Arbitrum, Optimism, BNB Chain, Robinhood) answers from the extension', Object.values(reads).every((x) => x === 'ok'), JSON.stringify(reads));
    await call('setNetwork', { key: 'bsc' });
    st = await call('state');
    const feedBsc = await call('activityFeed');
    const swapBsc = await call('swapInfo');
    check('on BNB Chain: the coin is BNB, history is the wallet\'s own, Swap says it works on OysBio Chain only', st.network.symbol === 'BNB' && feedBsc.local === true && swapBsc.enabled === false && /OysBio Chain only/.test(swapBsc.reason || ''), swapBsc.reason || swapBsc.error);
    await ui.ev('location.reload()'); await sleep(3500);
    // the network picker (0.6.2): a sheet with search, every network with the one in use marked, test networks on a switch
    const head = await ui.ev(`(() => ({ pill: document.querySelector('.net-pill .nm')?.textContent || '', nfts: !!document.querySelector('[data-tab="nfts"]') }))()`);
    await ui.shot('16-bnb-home');
    await tap('.net-pill'); await sleep(600);
    const sheet = await ui.ev(`(() => ({ names: [...document.querySelectorAll('#net-list .nrow-main b')].map((b) => b.textContent), on: document.querySelector('#net-list .nrow.on b')?.textContent || '', test: !!document.getElementById('net-test'), add: !!document.querySelector('[data-act="net-add"]') }))()`);
    check('the header names the network; the picker lists every network with the one in use marked; no NFTs tab off OysBio Chain', head.pill === 'BNB Chain' && !head.nfts && ['OysBio Chain', 'OysBio Chain Testnet', 'Ethereum', 'Base', 'Arbitrum One', 'OP Mainnet', 'BNB Smart Chain', 'Robinhood Chain'].every((x) => sheet.names.includes(x)) && sheet.on === 'BNB Smart Chain' && sheet.test && sheet.add, JSON.stringify({ head, sheet }));
    await ui.shot('16a-network-picker');
    await ui.ev(`(() => { const i = document.getElementById('net-q'); i.value = 'arb'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300);
    const found = await ui.ev(`[...document.querySelectorAll('#net-list .nrow-main b')].map((b) => b.textContent)`);
    await tap('[data-act="net-pick"][data-key="arbitrum"]'); await sleep(1200);
    const picked = (await call('state')).network.key;
    const closed = !(await ui.ev(`!!document.getElementById('net-sheet')`));
    check('searching the picker narrows the list; choosing a network switches the wallet and closes the picker', found.length === 1 && found[0] === 'Arbitrum One' && picked === 'arbitrum' && closed, JSON.stringify({ found, picked, closed }));
    // 0.7.0: values in money. Prices come from the OysBio explorer (CoinGecko behind it); the home card shows the
    // network's total in the chosen currency, and the currency is a setting.
    const px = await call('prices');
    check('market prices are read from the OysBio explorer: the coins with a dollar price and the currency rates', px && px.assets && px.assets.eth && px.assets.eth.usd > 0 && px.fiat && px.fiat.usd === 1 && px.fiat.idr > 1000, JSON.stringify(px && px.assets && px.assets.eth));
    let fiatText = '';
    for (let i = 0; i < 30 && !fiatText; i++) { await sleep(500); fiatText = await ui.ev(`document.getElementById('fiat')?.innerText || ''`); }
    check('the home card shows the network\'s total in US dollars by default', /^\$\d/.test(fiatText), fiatText);
    check('an unknown currency is refused', /Unknown currency/.test((await call('setFiat', { code: 'xyz' })).error || ''));
    await call('setFiat', { code: 'idr' });
    await ui.ev('location.reload()'); await sleep(1500);
    fiatText = '';
    for (let i = 0; i < 30 && !/^Rp/.test(fiatText); i++) { await sleep(500); fiatText = await ui.ev(`document.getElementById('fiat')?.innerText || ''`); }
    check('after choosing rupiah in the settings, values are shown in rupiah', /^Rp \d/.test(fiatText) && (await call('state')).fiat === 'idr', fiatText);
    await ui.shot('16b-values-idr');
    await call('setFiat', { code: 'usd' });
    await call('setNetwork', { key: 'bsc' });
    // a site adds a network the wallet does not know: shown to the user, the RPC is asked for its chain id
    await dapp.ev(`(window.__r = window.oysbio.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x89', chainName: 'Polygon', rpcUrls: ['https://polygon-bor-rpc.publicnode.com'], nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 }, blockExplorerUrls: ['https://polygonscan.com'] }] }).then((x) => ({ x }), (e) => ({ code: e.code, m: e.message })), 1)`);
    p = await pending('addChain');
    check('wallet_addEthereumChain asks before adding a network', !!p && p.payload.network.id === 137 && p.payload.network.rpc === 'https://polygon-bor-rpc.publicnode.com');
    await approvalShot('17-approve-add-network');
    await call('resolve', { id: p.id, approve: true });
    const addRes = await dapp.ev('window.__r');
    check('after approval the wallet is on the added network', addRes.x === null && (await dapp.ev(`window.oysbio.request({ method: 'eth_chainId' })`)) === '0x89' && (await call('portfolio')).balance === '0', addRes.m || '');
    check('a site cannot add a network whose coin does not have 18 decimals', (await dapp.ev(`window.oysbio.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x7a', chainName: 'X', rpcUrls: ['https://x.example'], nativeCurrency: { name: 'X', symbol: 'X', decimals: 6 } }] }).then(() => 0, (e) => e.code)`)) === -32602);
    check('an RPC that serves another chain is refused', /serves chain 1, not 100/.test((await call('addNetwork', { name: 'Gnosis', rpc: 'https://ethereum-rpc.publicnode.com', chainId: '100', symbol: 'XDAI' })).error || ''));
    check('an RPC over plain http is refused', /https/.test((await call('addNetwork', { name: 'Gnosis', rpc: 'http://rpc.gnosischain.com', chainId: '100', symbol: 'XDAI' })).error || ''));
    // change the RPC of a built-in network, a wrong one refused, and back to the built-in one
    check('changing the RPC of Base to one for another chain is refused', /serves chain 1, not 8453/.test((await call('setRpc', { key: 'base', rpc: 'https://ethereum-rpc.publicnode.com' })).error || ''));
    await call('setRpc', { key: 'base', rpc: 'https://base-rpc.publicnode.com' });
    let baseNet = (await call('state')).networks.find((x) => x.key === 'base');
    const custom = baseNet.rpc === 'https://base-rpc.publicnode.com' && baseNet.rpcCustom === true;
    await call('setRpc', { key: 'base', rpc: '' });
    baseNet = (await call('state')).networks.find((x) => x.key === 'base');
    check('the RPC of Base can be changed and set back to the built-in one', custom && baseNet.rpc === 'https://mainnet.base.org' && !baseNet.rpcCustom);
    // the same by hand in Settings, Networks
    await ui.ev('location.reload()'); await sleep(2500);
    await tap('[data-view="settings"]'); await sleep(700);
    await tap('[data-view="networks"]'); await sleep(700);
    const listText = await ui.ev(`document.querySelector('.net-list')?.innerText || ''`);
    check('Settings, Networks lists each network with its chain ID and RPC', /Polygon/.test(listText) && /8453/.test(listText) && /bsc-rpc\.publicnode\.com/.test(listText), listText.replace(/\s+/g, ' ').slice(0, 160));
    await ui.shot('18-networks');
    await tap('[data-act="go"][data-view="network"]'); await sleep(500);
    await ui.ev(`(() => { document.getElementById('nn').value = 'Gnosis'; document.getElementById('nr').value = 'https://rpc.gnosischain.com'; document.getElementById('nc').value = '100'; document.getElementById('ns').value = 'xdai'; })()`);
    await ui.shot('19-add-network');
    await ui.ev(`document.querySelector('form[data-form="network"]').requestSubmit()`);
    let gno = null;
    for (let i = 0; i < 30 && !gno; i++) { await sleep(400); gno = (await call('state')).networks.find((x) => x.key === 'custom-100'); }
    check('a network added by hand is checked and saved', !!gno && gno.symbol === 'XDAI' && gno.rpc === 'https://rpc.gnosischain.com', gno ? '' : await ui.ev(`document.querySelector('.note')?.innerText || ''`));
    await sleep(800);
    await tap('[data-act="net-remove"][data-key="custom-100"]'); await sleep(800);
    await call('removeNetwork', { key: 'custom-137' });
    st = await call('state');
    check('added networks can be removed; removing the one in use goes back to OysBio Chain', !st.networks.some((x) => x.custom) && st.network.key === 'mainnet');
    check('built-in networks cannot be removed', /Only networks you added/.test((await call('removeNetwork', { key: 'ethereum' })).error || ''));
    await call('setNetwork', { key: 'testnet' });
    await tap('[data-view="home"]'); await sleep(600);
  }

  // The bridge between other chains inside the wallet (0.6.0): the routers compared, a firm quote checked and shown for
  // review, and the wallet's own transaction to the router's pinned contract. The test account holds nothing on Base,
  // so "Confirm" is refused by the chain for lack of funds: nothing is sent anywhere.
  {
    const RELAY_DEPOSITORY = '0x4cd00e387622c35bddb9b4c962c136462338bc31';
    await call('setNetwork', { key: 'mainnet' });
    await ui.ev('location.reload()'); await sleep(2500);
    await tap('.action[data-view="bridge"]');
    const formOk = await ui.ev(`new Promise((res) => { const end = Date.now() + 25000; const t = () => { const s = document.getElementById('bf'); if (s && s.options.length >= 5) res(true); else if (Date.now() > end) res(false); else setTimeout(t, 250); }; t(); })`);
    const opts = await ui.ev(`[...document.querySelectorAll('#bf option')].map((o) => o.value).join(',') + ' | ' + [...document.querySelectorAll('#bt option')].map((o) => o.value).join(',')`);
    check('Bridge in the wallet: pays from the EVM chains, delivers to every chain of the bridge (Solana, TRON, Dogecoin too)', formOk && /base-eth/.test(opts.split('|')[0]) && !/sol/.test(opts.split('|')[0]) && /sol/.test(opts.split('|')[1]) && /doge/.test(opts.split('|')[1]), opts);
    const balOk = await ui.ev(`new Promise((res) => { const end = Date.now() + 20000; const t = () => { const p = document.getElementById('br-bal'); if (p && /Balance 0 ETH on Base/.test(p.innerText)) res(true); else if (Date.now() > end) res(p ? p.innerText : false); else setTimeout(t, 300); }; t(); })`);
    check('the balance on Base is read by the wallet itself, with Max', balOk === true, String(balOk));
    check('the recipient is this wallet on an EVM destination, with Change', /To this wallet on Arbitrum/.test(await ui.ev(`document.getElementById('br-to')?.innerText || ''`)));
    await ui.ev(`(() => { const i = document.getElementById('am'); i.value = '0.02'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('form[data-form="bridge"]').requestSubmit(); })()`);
    const routesOk = await ui.ev(`new Promise((res) => { const end = Date.now() + 45000; const t = () => { const r = [...document.querySelectorAll('.br-route')]; if (r.length >= 3) res(true); else if (Date.now() > end) res(false); else setTimeout(t, 300); }; t(); })`);
    const rtext = await ui.ev(`[...document.querySelectorAll('.br-route')].map((r) => r.dataset.router + ': ' + r.innerText.replace(/\\s+/g, ' ')).join(' | ')`);
    check('Compare routes: Relay, Across, deBridge and NEAR Intents with cost and time, the best price marked', routesOk && ['relay', 'across', 'debridge', 'near'].every((k) => rtext.includes(k + ':')) && /Best price/.test(rtext) && /Cost \$/.test(rtext), rtext.slice(0, 300));
    await ui.shot('20-bridge-routes');
    await ui.ev(`(() => { const r = document.querySelector('.br-route[data-router="relay"] input'); if (r && !r.disabled) r.checked = true; document.querySelector('form[data-form="bridge"]').requestSubmit(); })()`);
    const reviewOk = await ui.ev(`new Promise((res) => { const end = Date.now() + 45000; const t = () => { if (document.getElementById('br-review')) res(true); else if (Date.now() > end) res(document.querySelector('.note')?.innerText || false); else setTimeout(t, 300); }; t(); })`);
    const rv = await ui.ev(`document.getElementById('br-review')?.innerText || ''`);
    check('Review: a firm quote from Relay, checked, with what arrives, the route, the cost and the network fee', reviewOk === true && /Relay/.test(rv) && /0\.02 ETH/.test(rv) && /about/.test(rv) && /Network fee/.test(rv), String(reviewOk) + ' ' + rv.replace(/\s+/g, ' ').slice(0, 200));
    await ui.shot('21-bridge-review');
    check('with nothing on Base the review says so and Confirm is off', /Not enough ETH on Base/.test(rv) && (await ui.ev(`document.querySelector('[data-act="bconfirm"]').disabled`)) === true);
    // what would be signed: the background's plan (the same call the review screen made)
    const prep = await call('bridgePrepare', { mode: 'standard', router: 'relay', from: 'base-eth', to: 'arb-eth', amount: '20000000000000000' });
    check('the plan pays Relay\'s pinned depository on Base, exactly the amount, from this wallet', !!prep.plan && prep.plan.chainId === 8453 && prep.plan.tx.to === RELAY_DEPOSITORY && prep.plan.tx.value === '20000000000000000' && prep.plan.recipient.toLowerCase() === (await call('state')).accounts[(await call('state')).selected].address.toLowerCase(), prep.error || JSON.stringify(prep.plan && prep.plan.tx).slice(0, 120));
    const sent = await call('bridgeConfirm', { id: prep.id });
    check('Confirm anyway: the chain refuses it for lack of funds, nothing is sent', /insufficient|funds|exceeds the balance/i.test(sent.error || ''), (sent.error || JSON.stringify(sent)).slice(0, 160));
    check('a used review cannot be confirmed twice', /no longer current/.test((await call('bridgeConfirm', { id: prep.id })).error || ''));
    // Private: NEAR Intents' confidential swap, its deposit address checked against NEAR Intents' signature
    const priv = await call('bridgePrepare', { mode: 'private', from: 'base-eth', to: 'sol', amount: '30000000000000000', recipient: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' });
    check('Private: a confidential quote checked against NEAR Intents\' signature; the wallet would pay its deposit address exactly the amount', !!priv.plan && priv.plan.kind === 'deposit' && priv.plan.mode === 'private' && /^0x[0-9a-fA-F]{40}$/.test(priv.plan.depositAddress) && priv.plan.tx.to === priv.plan.depositAddress && priv.plan.tx.value === '30000000000000000', priv.error || JSON.stringify(priv.plan && priv.plan.tx).slice(0, 120));
    const bad = await call('bridgePrepare', { mode: 'standard', router: 'relay', from: 'base-eth', to: 'sol', amount: '20000000000000000', recipient: '0x1234567890abcdef1234567890abcdef12345678' });
    check('an EVM address for a Solana destination is refused before any quote', /not an address on Solana/.test(bad.error || ''), bad.error);
    await tap('[data-view="bridge"]'); await sleep(400);
    await call('setNetwork', { key: 'testnet' });
    await ui.ev('location.reload()'); await sleep(2500);
  }

  await call('disconnect', { origin: DAPP });
  await sleep(600);
  check('after disconnect the site sees no account', (await dapp.ev(`window.oysbio.request({ method: 'eth_accounts' }).then((a) => a.length)`)) === 0);
  const leak = await dapp.ev(`chrome?.runtime?.sendMessage ? 'has-runtime' : 'none'`).catch(() => 'none');
  check('web page cannot call the wallet interface', leak === 'none', leak);

  // several wallets: a new one (its phrase is shown once) and an imported one, each with its own accounts
  const before = (await call('state')).accounts.length;
  const added = await call('addWallet', {});
  check('a second wallet gets its own new 12-word recovery phrase', !!added.mnemonic && added.mnemonic.split(' ').length === 12 && added.wallet === 'Wallet 2');
  const abandon = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const imported = await call('addWallet', { mnemonic: abandon });
  st = await call('state');
  check('an imported recovery phrase becomes Wallet 3 with its first account in use', imported.wallet === 'Wallet 3' && st.wallets.length === 3 && st.accounts[st.selected].address === '0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
  check('the same phrase cannot be added twice', /already in the wallet/.test((await call('addWallet', { mnemonic: abandon })).error || ''));
  await call('addAccount', { wallet: 2 });
  st = await call('state');
  check('a new account goes into the chosen wallet', st.accounts.length === before + 3 && st.accounts[st.selected].wallet === 2 && st.accounts[st.selected].address === '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0');
  const revealed = await call('reveal', { password: 'another-pass-2' });
  check('settings show every recovery phrase', revealed.phrases.length === 2 && revealed.phrases[1].mnemonic === abandon);

  // a keystore file (JSON, geth's format, built for this run from a random key) chosen in the popup, decrypted with its own password
  const ks = makeKeystore('correct horse 7');
  const keystore = ks.json;
  await ui.ev(`location.reload()`); await sleep(2000);
  await tap('[data-view="accounts"]'); await seen('.group'); await sleep(500);
  check('accounts screen groups the accounts by wallet', (await ui.ev(`document.querySelectorAll('.group').length`)) === 3);
  await ui.shot('9-accounts');
  await tap('[data-view="addWallet"]'); await sleep(400);
  await tap('[data-view="importJson"]'); await sleep(400);
  await ui.ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(keystore)}], 'UTC--keystore.json', { type: 'application/json' })); const i = document.getElementById('kf'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(500);
  check('the chosen file shows its account before importing', (await ui.ev(`document.getElementById('kf-info').textContent`)).toLowerCase().includes(ks.address.slice(0, 6).toLowerCase()));
  await ui.ev(`(() => { document.getElementById('kp').value = 'wrong password'; document.querySelector('form[data-form="import-json"]').requestSubmit(); })()`);
  await sleep(2500);
  check('a wrong file password is refused', /Wrong password/.test(await ui.ev(`document.querySelector('.note')?.textContent || ''`)));
  await ui.ev(`(() => { document.getElementById('kp').value = 'correct horse 7'; document.querySelector('form[data-form="import-json"]').requestSubmit(); })()`);
  await sleep(4000);
  st = await call('state');
  check('the keystore account is imported and in use', st.accounts[st.selected].address === ks.address && st.accounts[st.selected].type === 'key');
  await ui.shot('10-imported');
  const storedNow = await ui.ev(`chrome.storage.local.get(null).then((d) => JSON.stringify(d))`);
  check('neither the keystore file nor its password is stored', !storedNow.includes('correct horse') && !storedNow.includes(JSON.parse(keystore).crypto.ciphertext));
  await call('select', { index: 0 });

  // first run with a wallet the user already has: a private key, then a keystore file, each through the screens
  const startKey = generatePrivateKey();
  const startWith = async (view, fill) => {
    await call('reset', { confirm: 'RESET' });
    await ui.ev('location.reload()'); await sleep(1500);
    await tap('[data-view="restore"]'); await sleep(300);
    await tap(`[data-view="${view}"]`); await sleep(300);
    await ui.ev(fill);
    await sleep(4500);
    return call('state');
  };
  st = await startWith('startKey', `(() => { document.getElementById('sk').value = '${startKey.slice(2)}'; document.getElementById('pw').value = 'start-pass-1'; document.getElementById('pw2').value = 'start-pass-1'; document.querySelector('form[data-form="start-key"]').requestSubmit(); })()`);
  check('first run with a private key opens a wallet with that one account and no recovery phrase', st.hasWallet && st.unlocked && st.accounts.length === 1 && st.accounts[0].address === privateKeyToAccount(startKey).address && st.wallets.length === 0);
  st = await startWith('startJson', `(() => { const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(keystore)}], 'UTC--keystore.json', { type: 'application/json' })); const i = document.getElementById('kf'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); setTimeout(() => { document.getElementById('kp').value = 'correct horse 7'; document.getElementById('pw').value = 'start-pass-2'; document.getElementById('pw2').value = 'start-pass-2'; document.querySelector('form[data-form="start-json"]').requestSubmit(); }, 400); })()`);
  check('first run with a keystore file opens a wallet with that account', st.hasWallet && st.unlocked && st.accounts.length === 1 && st.accounts[0].address === ks.address && st.accounts[0].type === 'key');
  await ui.shot('12-start-keystore');
  const firstPhrase = await call('addWallet', { mnemonic: abandon });
  st = await call('state');
  check('a recovery phrase added to a key-only wallet becomes Wallet 1', firstPhrase.wallet === 'Wallet 1' && st.wallets.length === 1 && st.accounts.length === 2);
  check('the key-only start keeps the new password only', (await call('lock')) && !(await call('unlock', { password: 'start-pass-2' })).error);
  ui.close(); dapp.close();
} catch (e) {
  check('e2e run', false, e.message);
} finally {
  browser.kill();
  await sleep(800);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  console.log(`\n${results.length} checks: ${results.filter(Boolean).length} passed, ${results.filter((x) => !x).length} failed`);
  process.exit(results.every(Boolean) ? 0 : 1);
}
