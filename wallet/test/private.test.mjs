// The private bridge in the wallet (src/core/private.js): read only, from the explorer; the wallet sends nothing.
//   node --test test/private.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETWORKS } from '../src/core/networks.js';
import { privateInfo } from '../src/core/private.js';

const M = { ...NETWORKS.mainnet, key: 'mainnet-test-' + Math.random() };
const T = { ...NETWORKS.testnet, key: 'testnet-test-' + Math.random() };
const answers = (privacy, intents, xchain = null) => async (url) => {
  const body = url.endsWith('/api/privacy') ? privacy : url.endsWith('/api/intents') ? intents : url.endsWith('/api/xchain') ? xchain : null;
  return { ok: body !== null, status: body === null ? 404 : 200, json: async () => body };
};
const POOL = '0x' + '5'.repeat(40);

test('open: the pool\'s token, the relayer fee, in over the bridge, out to the bridge chain and the router\'s chains', async () => {
  const p = await privateInfo(M, answers(
    { available: true, pool: POOL, asset: '0x' + '7'.repeat(40), assetSymbol: 'ETH', symbol: 'OYS', relayer: { available: true, feeBPS: 200 } },
    { enabled: true, bridge: { name: 'Base' }, remote: { router: 'Across', chains: [{ name: 'Ethereum' }, { name: 'Robinhood Chain' }, { name: 'Arbitrum' }] } },
  ));
  assert.equal(p.enabled, true);
  assert.equal(p.symbol, 'ETH');
  assert.equal(p.feeBps, 200);
  assert.equal(p.into, 'Base');
  assert.deepEqual(p.to, ['Base', 'Ethereum', 'Robinhood Chain', 'Arbitrum']);
  assert.equal(p.router, 'Across');
  assert.equal(p.url, 'https://app.oys.bio/private?tab=bridge');
  assert.equal(p.reason, '');
});

test('the testnet: the coin pool, Sepolia only, the testnet app', async () => {
  const p = await privateInfo(T, answers({ available: true, pool: POOL, asset: 'native', symbol: 'tOYS', relayer: { available: false, feeBPS: 500 } }, { enabled: true, bridge: { name: 'Sepolia' } }));
  assert.equal(p.symbol, 'tOYS');
  assert.equal(p.feeBps, 500);
  assert.deepEqual(p.to, ['Sepolia']);
  assert.equal(p.router, null);
  assert.equal(p.url, 'https://app.oys.bio/testnet/private?tab=bridge');
  assert.match(p.reason, /relayer is resting/);
});

test('not open: neither a pool nor the bridge between chains; names from the explorer cleaned of markup', async () => {
  const p = await privateInfo({ ...M, key: 'x' + Math.random() }, answers({ available: false, reason: 'later' }, { enabled: true, bridge: { name: 'Base' } }));
  assert.equal(p.enabled, false);
  assert.match(p.reason, /not open on OysBio Chain yet/);
  const q = await privateInfo({ ...T, key: 'y' + Math.random() }, answers({ available: true, pool: POOL, symbol: 'tOYS', relayer: { available: true, feeBPS: 500 } }, { enabled: true, bridge: { name: '<img src=x>Base' }, remote: { chains: [{ name: 'Eth"ereum' }] } }));
  assert.equal(q.into, 'img srcxBase');
  assert.deepEqual(q.to, ['img srcxBase', 'Ethereum']);
});

test('between other chains (mainnet): NEAR Intents, its chains once each, the fee, the Bridge page of the app', async () => {
  const p = await privateInfo({ ...M, key: 'x2' + Math.random() }, answers(
    { available: false }, { enabled: false },
    { enabled: true, router: 'NEAR Intents', feeBps: 200, assets: [{ chain: 'Base', symbol: 'ETH' }, { chain: 'Base', symbol: 'USDC' }, { chain: 'Solana', symbol: 'SOL' }, { chain: 'TRON', symbol: 'USDT' }] },
  ));
  assert.equal(p.enabled, true);
  assert.equal(p.mode, 'xchain');
  assert.equal(p.feeBps, 200);
  assert.equal(p.router, 'NEAR Intents');
  assert.deepEqual(p.to, ['Base', 'Solana', 'TRON']);
  assert.equal(p.url, 'https://app.oys.bio/bridge');
});
