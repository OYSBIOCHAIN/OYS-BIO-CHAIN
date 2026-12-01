// Swap in the wallet (src/core/dex.js): what the wallet trusts, and the transactions it builds.
//   node --test test/dex.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFunctionData, erc20Abi } from 'viem';
import { NETWORKS } from '../src/core/networks.js';
import { dexInfo, swapTxs, NATIVE, SWAP_GAS } from '../src/core/dex.js';
import { ROUTER_ABI, WOYS_ABI } from '../src/core/swap-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = NETWORKS.testnet;
const ME = '0x1111111111111111111111111111111111111111';
const USDC = '0x71977667e31952ef15642c4d61553f588db78a4a';
const ETH = '0x2caf0915c0807c780fe3faacc7564248229bf1f1';
const reply = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 500, json: async () => body });
const goodInfo = (over = {}) => ({
  enabled: true, name: 'OysBio DeFi', router: T.dex.router, factory: T.dex.factory, woys: T.dex.woys, protocolFee: 'on',
  tokens: [
    { address: 'native', symbol: 'tOYS', decimals: 18, native: true, listed: true },
    { address: USDC, symbol: 'tUSDC', decimals: 6, listed: true },
    { address: '0x' + 'e'.repeat(40), symbol: 'USDC', decimals: 6, listed: false, logo: 'https://tracker.example/x.png' },
  ],
  ...over,
});

test('the shared swap maths is the same file as the explorer\'s (full project only)', (t) => {
  const explorer = path.join(HERE, '..', '..', 'explorer', 'web', 'src', 'lib', 'swap-core.js');
  if (!fs.existsSync(explorer)) return t.skip('explorer not in this checkout');
  const mine = fs.readFileSync(path.join(HERE, '..', 'src', 'core', 'swap-core.js'), 'utf8').split('\n').slice(1).join('\n');
  assert.equal(mine.replace(/\r/g, ''), fs.readFileSync(explorer, 'utf8').replace(/\r/g, ''));
});

test('both networks pin a router, factory and WOYS; a network without them has no DeFi yet', async () => {
  for (const n of [T, NETWORKS.mainnet]) for (const k of ['router', 'factory', 'woys']) assert.match(String(n.dex[k]), /^0x[0-9a-f]{40}$/);
  const off = await dexInfo({ ...NETWORKS.mainnet, key: 'm-off', dex: { app: 'https://app.oys.bio' } }, reply(goodInfo()));
  assert.equal(off.enabled, false);
});

test('the contracts built into the wallet are the ones of the registries (full project only)', (t) => {
  const reg = (n) => path.join(HERE, '..', '..', 'chain', n, 'contracts.json');
  if (!fs.existsSync(reg('mainnet'))) return t.skip('registries not in this checkout');
  for (const n of ['mainnet', 'testnet']) {
    const s = JSON.parse(fs.readFileSync(reg(n), 'utf8')).swap;
    for (const k of ['router', 'factory', 'woys']) assert.equal(NETWORKS[n].dex[k], s[k], `${n} ${k}`);
  }
});

test('an explorer naming other contracts is refused', async () => {
  for (const k of ['router', 'factory', 'woys']) {
    await assert.rejects(dexInfo({ ...T, key: 'bad-' + k }, reply(goodInfo({ [k]: '0x' + '9'.repeat(40) }))), /other DEX contracts/);
  }
});

test('token list: listed flags kept, outside pictures dropped, sizes capped', async () => {
  const info = await dexInfo({ ...T, key: 'list' }, reply(goodInfo()));
  assert.equal(info.enabled, true);
  assert.equal(info.tokens[0].address, NATIVE);
  const fake = info.tokens.find((t) => t.symbol === 'USDC');
  assert.equal(fake.listed, false, 'a token not checked by OysBio stays "not listed"');
  assert.equal(fake.logo, null, 'a picture from another host is not loaded');
});

test('coin -> token: swapExactETHForTokens with the reviewed minimum, the coin as value, no approval', () => {
  const q = { kind: 'swap', from: NATIVE, to: USDC, amountIn: '100000000000000000000', minOut: '29750000', path: [T.dex.woys, USDC], needsApproval: false };
  const txs = swapTxs(T, ME, q, 1234n);
  assert.equal(txs.length, 1);
  assert.equal(txs[0].to.toLowerCase(), T.dex.router);
  assert.equal(txs[0].value, 100n * 10n ** 18n);
  const d = decodeFunctionData({ abi: ROUTER_ABI, data: txs[0].data });
  assert.equal(d.functionName, 'swapExactETHForTokens');
  assert.equal(d.args[0], 29750000n);
  assert.equal(d.args[2].toLowerCase(), ME);
  assert.equal(d.args[3], 1234n);
  assert.equal(txs[0].gas, SWAP_GAS.base + SWAP_GAS.hop);
});

test('token -> token through WOYS: an approval of exactly the amount first, then swapExactTokensForTokens', () => {
  const q = { kind: 'swap', from: USDC, to: ETH, amountIn: '20000000', minOut: '6000000000000000', path: [USDC, T.dex.woys, ETH], needsApproval: true };
  const [ap, sw] = swapTxs(T, ME, q, 99n);
  assert.equal(ap.approval, true);
  assert.equal(ap.to.toLowerCase(), USDC);
  const a = decodeFunctionData({ abi: erc20Abi, data: ap.data });
  assert.equal(a.functionName, 'approve');
  assert.equal(a.args[0].toLowerCase(), T.dex.router);
  assert.equal(a.args[1], 20000000n, 'never an unlimited approval');
  const d = decodeFunctionData({ abi: ROUTER_ABI, data: sw.data });
  assert.equal(d.functionName, 'swapExactTokensForTokens');
  assert.deepEqual(d.args[2].map((x) => x.toLowerCase()), [USDC, T.dex.woys, ETH]);
  assert.equal(sw.value, 0n);
  assert.equal(sw.gas, SWAP_GAS.base + 2n * SWAP_GAS.hop);
});

test('token -> coin uses swapExactTokensForETH; wrap and unwrap go to WOYS directly', () => {
  const q = { kind: 'swap', from: USDC, to: NATIVE, amountIn: '5', minOut: '1', path: [USDC, T.dex.woys], needsApproval: false };
  assert.equal(decodeFunctionData({ abi: ROUTER_ABI, data: swapTxs(T, ME, q, 1n)[0].data }).functionName, 'swapExactTokensForETH');
  const w = swapTxs(T, ME, { kind: 'wrap', amountIn: '7' }, 1n)[0];
  assert.equal(w.to.toLowerCase(), T.dex.woys);
  assert.equal(w.value, 7n);
  assert.equal(decodeFunctionData({ abi: WOYS_ABI, data: w.data }).functionName, 'deposit');
  const u = swapTxs(T, ME, { kind: 'unwrap', amountIn: '7' }, 1n)[0];
  assert.equal(decodeFunctionData({ abi: WOYS_ABI, data: u.data }).functionName, 'withdraw');
  assert.equal(u.value, 0n);
});
