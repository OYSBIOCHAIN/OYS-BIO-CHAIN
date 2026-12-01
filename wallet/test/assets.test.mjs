import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData } from 'viem';
import { linkUrl, inlineImage, inlineJson, erc1155Transfer, erc1155Abi, nftMedia } from '../src/core/assets.js';
import { encodeAbiParameters } from 'viem';

const A = '0x' + '11'.repeat(20);
const B = '0x' + '22'.repeat(20);
const C = '0x' + '33'.repeat(20);

test('ERC-1155 send: safeTransferFrom with the id, the amount and empty data', () => {
  const tx = erc1155Transfer(C, A, B, 7n, 3n);
  const d = decodeFunctionData({ abi: erc1155Abi, data: tx.data });
  assert.equal(d.functionName, 'safeTransferFrom');
  assert.equal(d.args[0].toLowerCase(), A);
  assert.equal(d.args[1].toLowerCase(), B);
  assert.equal(d.args[2], 7n);
  assert.equal(d.args[3], 3n);
  assert.equal(d.args[4], '0x');
  assert.equal(tx.to.toLowerCase(), C);
  assert.equal(tx.value, 0n);
  assert.equal(tx.data.slice(0, 10), '0xf242432a', 'standard ERC-1155 selector');
});

test('NFT links: https and ipfs only, never local or private hosts, plain http or scripts', () => {
  assert.equal(linkUrl('ipfs://bafyabc/1.json'), 'https://ipfs.io/ipfs/bafyabc/1.json');
  assert.equal(linkUrl('ipfs://ipfs/bafyabc'), 'https://ipfs.io/ipfs/bafyabc');
  assert.equal(linkUrl('https://nft.example.com/meta/1'), 'https://nft.example.com/meta/1');
  for (const bad of ['http://nft.example.com/1', 'javascript:alert(1)', 'file:///etc/passwd', 'https://localhost/x', 'https://127.0.0.1/x', 'https://192.168.1.1/admin', 'https://10.0.0.5/', 'https://172.16.3.4/', 'https://169.254.169.254/latest', 'https://[::1]/', 'https://printer.local/', 'https://user:pw@nft.example.com/', 'ipfs://bad path<script>', '', null]) {
    assert.equal(linkUrl(bad), null, String(bad));
  }
});

test('NFT images: only inline base64 images are shown; remote, odd or huge ones are not', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const svg = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
  assert.equal(inlineImage(png), png);
  assert.equal(inlineImage(svg), svg);
  for (const bad of ['https://nft.example.com/1.png', 'data:text/html;base64,PGgxPg==', 'data:image/png,raw', 'data:image/png;base64,' + 'A'.repeat(200001), 'data:image/png;base64,abc"onerror=x']) {
    assert.equal(inlineImage(bad), null, bad.slice(0, 40));
  }
});

test('NFT metadata: inline JSON (base64 or text) is read; anything else is not fetched', () => {
  const meta = { name: 'Leaf #7', image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' };
  const b64 = Buffer.from(JSON.stringify(meta)).toString('base64');
  assert.deepEqual(inlineJson(`data:application/json;base64,${b64}`), meta);
  assert.deepEqual(inlineJson(`data:application/json,${encodeURIComponent(JSON.stringify(meta))}`), meta);
  assert.equal(inlineJson('https://nft.example.com/1.json'), null);
  assert.equal(inlineJson('data:application/json;base64,not-json!!'), null);
});

test('NFT media stored outside the chain comes through the OysBio explorer; no other host is contacted', async () => {
  const net = { key: 'testnet', id: 69798, name: 'T', symbol: 'tOYS', rpc: 'https://rpc.test', explorer: 'https://explorer.test', testnet: true };
  const png = 'data:image/png;base64,' + Buffer.alloc(300000, 7).toString('base64');
  const seen = [];
  let explorerAnswer;
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input && input.url ? input.url : input);
    seen.push(url);
    if (url.startsWith(net.rpc)) {
      const body = JSON.parse(init.body);
      const one = (b) => ({ jsonrpc: '2.0', id: b.id, result: encodeAbiParameters([{ type: 'string' }], ['https://meta.example/9.json']) });
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith(net.explorer)) return new Response(JSON.stringify(explorerAnswer), { headers: { 'content-type': 'application/json' } });
    throw new Error('unexpected host ' + url);
  };
  try {
    explorerAnswer = { name: 'Nine', description: 'From the explorer', image: png, imageUrl: 'https://img.example/9.png', metadataUrl: 'https://meta.example/9.json', error: null };
    let m = await nftMedia(net, { token: '0x' + 'ab'.repeat(20), tokenId: '9', kind: 'ERC-721' });
    assert.equal(m.image, png, 'a picture of up to about 1 MB from the explorer is shown');
    assert.equal(m.name, 'Nine');
    assert.equal(m.via, 'explorer');
    assert.equal(m.metadataUrl, 'https://meta.example/9.json');
    assert.ok(seen.every((u) => u.startsWith(net.rpc) || u.startsWith(net.explorer)), seen.join(' '));
    assert.ok(seen.some((u) => /^https:\/\/explorer\.test\/api\/nft\/0x[0-9a-fA-F]{40}\/9$/.test(u)), 'the explorer is asked for this token');

    explorerAnswer = { image: 'data:text/html;base64,PGgxPg==', imageUrl: 'http://10.0.0.1/x', metadataUrl: 'https://127.0.0.1/m.json', error: 'picture: the host points to a private or reserved address' };
    m = await nftMedia(net, { token: '0x' + 'ab'.repeat(20), tokenId: '9', kind: 'ERC-721' });
    assert.equal(m.image, null, 'anything that is not a base64 picture is dropped');
    assert.equal(m.imageUrl, undefined, 'links to plain http or private hosts are dropped');
    assert.equal(m.metadataUrl, 'https://meta.example/9.json', 'the on-chain link stays when the explorer offers a private one');
    assert.match(m.problem, /private or reserved/);
  } finally {
    globalThis.fetch = real;
  }
});

test('token pictures: a small inline picture from the explorer is shown, a large or remote one is not', () => {
  const small = 'data:image/webp;base64,' + 'A'.repeat(9000);
  assert.equal(inlineImage(small, 16001), small);
  assert.equal(inlineImage('data:image/webp;base64,' + 'A'.repeat(17000), 16001), null);
  assert.equal(inlineImage('https://example.com/logo.png', 16001), null);
});
