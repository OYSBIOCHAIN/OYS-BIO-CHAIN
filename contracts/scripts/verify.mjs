import fs from 'node:fs';
import path from 'node:path';
import { getAddress } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { ROOT, args, network, loadAccount, readRegistry, writeRegistry, artifact } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
const explorer = String(a.get('explorer', 'http://127.0.0.1:4000') ).replace(/\/$/, '');
const publicUrl = String(a.get('public-explorer', explorer)).replace(/\/$/, '');
const base = a.get('api-base') ? String(a.get('api-base')).replace(/\/$/, '') : explorer + (net.info.testnet ? `/${net.name}` : '') + '/api';
const account = loadAccount(path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`)));
const origin = new URL(publicUrl).origin;
let cookie = '';

async function call(p, body) {
  const r = await fetch(base + p, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${j.error || ''}`);
  return j;
}

const { nonce } = await call('/auth/nonce');
const message = createSiweMessage({
  domain: new URL(publicUrl).host, address: getAddress(account.address), uri: origin, version: '1',
  chainId: net.info.chainId, nonce, issuedAt: new Date(), expirationTime: new Date(Date.now() + 600000),
  statement: 'Sign in to OysBio Explorer to verify contract source code. This does not send a transaction or cost any fee.',
});
await call('/auth/login', { message, signature: await account.signMessage({ message }) });
console.log(`signed in to ${base} as ${account.address}`);

const reg = readRegistry(net);
const jobs = [];
if (reg.contracts.OysBioMultiSender && (!reg.contracts.OysBioMultiSender.verified || a.has('again'))) jobs.push(['OysBioMultiSender', reg.contracts.OysBioMultiSender, 'src/OysBioMultiSender.sol:OysBioMultiSender', artifact('OysBioMultiSender').standardJsonInput]);
for (const n of ['OysBioMultiSenderV2', 'OysBioTimelock', 'OysBioMining', 'OysBioBoosterShop', 'OysBioValidatorStaking', 'OysBioHolderStaking', 'OysBioNFTMarket', 'OysBioFeeVault']) {
  const e = reg.contracts[n];
  if (e && (!e.verified || a.has('again'))) jobs.push([n, e, `src/${n}.sol:${n}`, artifact(n).standardJsonInput, artifact(n).compiler.version]);
}
for (const [key, entry] of Object.entries(reg.contracts)) if (key.startsWith('OysBioVesting') && (!entry.verified || a.has('again'))) jobs.push([key, entry, 'src/OysBioVesting.sol:OysBioVesting', artifact('OysBioVesting').standardJsonInput, artifact('OysBioVesting').compiler.version]);
for (const [key, entry] of Object.entries(reg.contracts)) if (key.startsWith('OysBioGrantVesting') && (!entry.verified || a.has('again'))) jobs.push([key, entry, 'src/OysBioGrantVesting.sol:OysBioGrantVesting', artifact('OysBioGrantVesting').standardJsonInput, artifact('OysBioGrantVesting').compiler.version]);
for (const [key, t] of Object.entries(reg.testTokens || {})) {
  if (t.verified && !a.has('again')) continue;
  // tUSD is the original MockERC20; the coin stand-ins (tUSDC, tETH, ...) are OysBioTestAsset.
  if (t.contract) jobs.push([key, t, `${artifact(t.contract).sourceName}:${t.contract}`, artifact(t.contract).standardJsonInput, artifact(t.contract).compiler.version]);
  else jobs.push([key, t, 'test/mocks/Mocks.sol:MockERC20', artifact('MockERC20').standardJsonInput]);
}
// Contracts written into block 0 by the launch genesis (official Mainnet): vesting and timelocks.
for (const v of reg.vesting || []) if (!v.verified || a.has('again')) jobs.push([`OysBioVesting (${v.allocation})`, v, 'src/OysBioVesting.sol:OysBioVesting', artifact('OysBioVesting').standardJsonInput, artifact('OysBioVesting').compiler.version]);
for (const t of (reg.governance && reg.governance.timelocks) || []) if (!t.verified || a.has('again')) jobs.push([`OysBioTimelock (${t.allocation})`, t, 'src/OysBioTimelock.sol:OysBioTimelock', artifact('OysBioTimelock').standardJsonInput, artifact('OysBioTimelock').compiler.version]);
const SAFE_DIR = path.join(ROOT, 'contracts', 'vendor', 'safe-1.4.1');
for (const name of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly']) {
  const entry = reg.contracts[name];
  if (!entry || (entry.verified && !a.has('again'))) continue;
  const v = JSON.parse(fs.readFileSync(path.join(SAFE_DIR, `${name}.json`), 'utf8'));
  jobs.push([name, entry, `${v.sourceName}:${name}`, JSON.parse(fs.readFileSync(path.join(SAFE_DIR, 'standard-input.json'), 'utf8')), JSON.parse(fs.readFileSync(path.join(SAFE_DIR, 'PROVENANCE.json'), 'utf8')).compiler.version]);
}
// The Safes written into block 0 by the launch genesis: SafeProxy 1.4.1 runtime code, the singleton in storage slot 0
// (sixth audit pass, 1 December 2026: until then the explorer showed them as unverified code).
for (const s of reg.genesisSafes || []) {
  if (!s.address || (s.verified && !a.has('again'))) continue;
  const v = JSON.parse(fs.readFileSync(path.join(SAFE_DIR, 'SafeProxy.json'), 'utf8'));
  jobs.push([`SafeProxy (${s.label || s.allocation})`, s, `${v.sourceName}:SafeProxy`, JSON.parse(fs.readFileSync(path.join(SAFE_DIR, 'standard-input.json'), 'utf8')), JSON.parse(fs.readFileSync(path.join(SAFE_DIR, 'PROVENANCE.json'), 'utf8')).compiler.version]);
}
// The DEX AMM (Uniswap V2 with three edits): WOYS, factory, router, and every pool the factory created.
const SWAP_DIR = path.join(ROOT, 'contracts', 'vendor', 'uniswap-v2');
if (reg.swap) {
  const sv = (n) => JSON.parse(fs.readFileSync(path.join(SWAP_DIR, `${n}.json`), 'utf8'));
  const input = (v) => JSON.parse(fs.readFileSync(path.join(SWAP_DIR, v.standardJsonInput), 'utf8'));
  for (const name of ['WOYS', 'UniswapV2Factory', 'UniswapV2Router02']) {
    const entry = reg.contracts[name];
    if (!entry || (entry.verified && !a.has('again'))) continue;
    const v = sv(name);
    jobs.push([name, entry, `${v.sourceName}:${name}`, input(v), v.compiler.version]);
  }
  const P = sv('UniswapV2Pair');
  for (const p of reg.swap.pairs || []) if (!p.verified || a.has('again')) jobs.push([`pool ${p.label}`, p, `${P.sourceName}:UniswapV2Pair`, input(P), P.compiler.version]);
}
// Smart routing of the testnet bridge: the swap-and-bridge contract of each route (bridge/live/deploy-swap-bridge.mjs).
for (const r of (reg.bridge && reg.bridge.routes) || []) {
  const e = r.swapBridge;
  if (e && e.address && (!e.verified || a.has('again'))) jobs.push(['OysBioSwapBridge', e, 'src/OysBioSwapBridge.sol:OysBioSwapBridge', artifact('OysBioSwapBridge').standardJsonInput, artifact('OysBioSwapBridge').compiler.version]);
}
// OysBio Intents (testnet): the settlement ledger and the deposit address factory
for (const [key, file] of [['OysBioIntents', 'src/intents/OysBioIntents.sol'], ['OysBioIntentDeposits', 'src/intents/OysBioIntentDeposits.sol'], ['OysBioRouterDeposits', 'src/intents/OysBioRouterDeposits.sol']]) {
  const e = reg.intents && reg.intents.contracts && reg.intents.contracts[key];
  if (e && e.address && (!e.verified || a.has('again'))) jobs.push([key, e, `${file}:${key}`, artifact(key).standardJsonInput, artifact(key).compiler.version]);
}
for (const [name, entry, contractName, input, compilerVersion] of jobs) {
  const art = name === 'OysBioMultiSender' ? artifact('OysBioMultiSender') : compilerVersion ? null : artifact('MockERC20');
  // The explorer limits verifications per minute: wait and retry on 429, and save progress after each one.
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await call('/verify', { address: entry.address, compilerVersion: compilerVersion || art.compiler.version, mode: 'standard-json', contractName, standardJson: JSON.stringify(input) });
      console.log(`${name} ${entry.address}: ${r.match || r.status || 'verified'}`);
      entry.verified = true;
      entry.verifiedAt = new Date().toISOString();
      // the public address of the page, also when the verification went through a tunnel to the server's explorer
      entry.verification = { explorer: `${publicUrl}${net.info.testnet && publicUrl === explorer ? '/' + net.name : ''}/address/${entry.address}`, match: r.match || null };
      break;
    } catch (e) {
      if (/already verified/i.test(e.message)) {
        console.log(`${name}: already verified`);
        entry.verified = true;
        break;
      }
      if (/HTTP 429/.test(e.message) && attempt < 5) {
        console.log(`${name}: explorer busy, waiting a minute`);
        await new Promise((res) => setTimeout(res, 65000));
        continue;
      }
      throw e;
    }
  }
  writeRegistry(net, reg);
}
writeRegistry(net, reg);
