// The bridge inside the wallet (src/core/bridge.js): the files it shares with the app are the app's own, the addresses
// it accepts fit the destination chain, and it refuses a bridge whose service, fee or assets are not the built-in ones.
//   node --test test/bridge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { bridgeInfo, fitsAsset, bridgePrepare } = await import('../src/core/bridge.js');
const { PINS } = await import('../src/core/pins.js');

test('the bridge code shared with the app is the app\'s own files (full project only)', (t) => {
  const app = path.join(HERE, '..', '..', 'explorer', 'web', 'src', 'lib');
  if (!fs.existsSync(app)) return t.skip('explorer not in this checkout');
  for (const f of ['smart-bridge.js', 'pins.js', 'xchain-client.js']) {
    const mine = fs.readFileSync(path.join(HERE, '..', 'src', 'core', f), 'utf8').split('\n').slice(1).join('\n');
    assert.equal(mine.replace(/\r/g, ''), fs.readFileSync(path.join(app, f), 'utf8').replace(/\r/g, ''), f);
  }
});

test('addresses fit the destination: EVM, Solana, TRON, Dogecoin', () => {
  const evm = { id: 'arb-eth', evm: true };
  const sol = { id: 'sol', evm: false };
  const tron = { id: 'tron-usdt', evm: false };
  const doge = { id: 'doge', evm: false };
  assert.equal(fitsAsset('0x1234567890abcdef1234567890abcdef12345678', evm), true);
  assert.equal(fitsAsset('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', evm), false);
  assert.equal(fitsAsset('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', sol), true);
  assert.equal(fitsAsset('0x1234567890abcdef1234567890abcdef12345678', sol), false);
  assert.equal(fitsAsset('TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH', tron), true);
  assert.equal(fitsAsset('TLyqzVGLV1srkB7dToTAEqgDSfPtXRJZYH', sol), false);
  assert.equal(fitsAsset('DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L', doge), true);
  assert.equal(fitsAsset('', evm), false);
});

function xchainInfo(over = {}) {
  const p = PINS[69797].xchain;
  return {
    enabled: true, chainId: 69797, router: 'NEAR Intents', api: p.api, confidentiality: p.confidentiality, feeBps: p.feeBps, feeRecipient: p.feeRecipient, maxLossBps: 500, quoteTtlSec: 3600,
    standard: { routers: ['relay', 'across', 'debridge', 'near'] },
    assets: Object.entries(p.assets).map(([id, asset]) => ({ id, asset, chain: id.startsWith('base') ? 'Base' : id.startsWith('sol') ? 'Solana' : 'Other', symbol: 'X', decimals: 18, evm: !!PINS[69797].xchain.standard.assets[id].chainId, chainId: PINS[69797].xchain.standard.assets[id].chainId || null, token: (p.tokens || {})[id] || null })),
    ...over,
  };
}
const answering = (body) => { globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => body }); };

test('bridge info: the built-in service and assets accepted; another fee recipient or asset refused', async () => {
  answering(xchainInfo());
  const ok = await bridgeInfo();
  assert.equal(ok.enabled, true);
  assert.deepEqual(ok.routers, ['relay', 'across', 'debridge', 'near']);
  const base = ok.assets.find((a) => a.id === 'base-usdc');
  assert.equal(base.chainId, 8453);
  assert.equal(base.token, '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
  assert.equal(ok.assets.find((a) => a.id === 'sol').chainId, null, 'Solana is not paid from this wallet');
  answering(xchainInfo({ feeRecipient: '0x' + '66'.repeat(20) }));
  assert.equal((await bridgeInfo()).enabled, false);
  const evil = xchainInfo();
  evil.assets[0] = { ...evil.assets[0], asset: 'nep141:evil.near' };
  answering(evil);
  assert.equal((await bridgeInfo()).enabled, false);
});

test('prepare: refused before any quote for a non-EVM origin, the same asset, no amount or an address of another chain', async () => {
  answering(xchainInfo());
  const info = await bridgeInfo();
  const me = '0x1234567890abcdef1234567890abcdef12345678';
  const ask = { info, mode: 'standard', router: 'relay', from: 'base-eth', to: 'arb-eth', amount: '1000', sender: me, recipient: me };
  globalThis.fetch = async () => { throw new Error('no quote should be asked'); };
  await assert.rejects(bridgePrepare({ ...ask, from: 'sol' }), /pays from EVM chains only/);
  await assert.rejects(bridgePrepare({ ...ask, to: 'base-eth' }), /two different assets/);
  await assert.rejects(bridgePrepare({ ...ask, amount: '0' }), /Enter an amount/);
  await assert.rejects(bridgePrepare({ ...ask, to: 'sol' }), /not an address on Solana/);
});
