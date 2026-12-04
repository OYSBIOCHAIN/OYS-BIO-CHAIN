import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBox, openBox, resealBox } from '../src/core/vault.js';
import { newMnemonic, cleanMnemonic, cleanKey, newVault, signerOf, publicAccounts, walletsOf, addHdAccount, addPhrase, addKeyAccount, newKeyVault } from '../src/core/accounts.js';
import { decryptKeystore, parseKeystore } from '../src/core/keystore.js';
import { makeKeystore } from './make-keystore.mjs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { NETWORKS, networkById, networkByKey, allNetworks, chainHex, checkRpcUrl, checkCustomNetwork } from '../src/core/networks.js';
import { verifyMessage, verifyTypedData, recoverTransactionAddress, parseEther } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_PHRASE = 'test test test test test test test test test test test junk';

test('vault: encrypts, opens with the password, refuses a wrong password, and never stores the phrase in clear', async () => {
  const vault = newVault(TEST_PHRASE);
  const { box, keyRaw } = await createBox('correct horse', vault);
  assert.equal(box.kdf, 'pbkdf2-sha256');
  assert.ok(box.iterations >= 600000);
  assert.ok(!JSON.stringify(box).includes('junk'));
  const opened = await openBox('correct horse', box);
  assert.deepEqual(opened.data, vault);
  assert.equal(opened.keyRaw, keyRaw);
  await assert.rejects(openBox('wrong horse', box), /Wrong password/);
  const tampered = { ...box, ct: box.ct.slice(0, -4) + (box.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
  await assert.rejects(openBox('correct horse', tampered), /Wrong password/);
  const other = await createBox('correct horse', vault);
  assert.notEqual(other.box.salt, box.salt);
  assert.notEqual(other.box.ct, box.ct);
});

test('vault: reseal after a change keeps the same password and uses a fresh nonce', async () => {
  const vault = newVault(TEST_PHRASE);
  const { box, keyRaw } = await createBox('correct horse', vault);
  addHdAccount(vault);
  const next = await resealBox(keyRaw, box, vault);
  assert.notEqual(next.iv, box.iv);
  assert.equal((await openBox('correct horse', next)).data.accounts.length, 2);
});

test('accounts: standard derivation path, new accounts, imported keys, bad input', () => {
  const vault = newVault(cleanMnemonic('  TEST test test test test test test test test test test   junk '));
  assert.equal(signerOf(vault, 0).address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  assert.equal(addHdAccount(vault), 1);
  assert.equal(signerOf(vault, 1).address, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  // an imported key: a random one for this run, written without 0x as people often paste it
  const raw = generatePrivateKey();
  const key = cleanKey(raw.slice(2));
  assert.equal(addKeyAccount(vault, key), 2);
  assert.equal(publicAccounts(vault)[2].address, privateKeyToAccount(raw).address);
  assert.throws(() => addKeyAccount(vault, key), /already/);
  assert.throws(() => cleanMnemonic('one two three'), /not a valid recovery phrase/);
  assert.throws(() => cleanKey('0x1234'), /64 hexadecimal/);
  assert.equal(newMnemonic().split(' ').length, 12);
  assert.notEqual(newMnemonic(), newMnemonic());
});

test('several wallets: a second recovery phrase with its own accounts; vaults from before keep working', () => {
  const vault = newVault(TEST_PHRASE);
  const second = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  assert.equal(addPhrase(vault, second), 1);
  assert.equal(signerOf(vault, 1).address, '0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
  assert.deepEqual(walletsOf(vault), [{ id: 0, name: 'Wallet 1' }, { id: 1, name: 'Wallet 2' }]);
  assert.equal(addHdAccount(vault, 1), 2, 'next account of wallet 2');
  assert.equal(signerOf(vault, 2).address, '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0');
  assert.equal(addHdAccount(vault, 0), 3, 'next account of wallet 1');
  assert.equal(signerOf(vault, 3).address, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
  assert.deepEqual(publicAccounts(vault).map((a) => a.wallet), [0, 1, 1, 0]);
  assert.throws(() => addPhrase(vault, second), /already in the wallet/);
  assert.throws(() => addPhrase(vault, TEST_PHRASE), /already in the wallet/);
  assert.throws(() => addHdAccount(vault, 7), /No such wallet/);
  // a vault written by 0.3.3 (no phrases, accounts without a wallet id)
  const old = { mnemonic: TEST_PHRASE, accounts: [{ type: 'hd', index: 0, name: 'Account 1' }] };
  assert.equal(signerOf(old, 0).address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  assert.deepEqual(walletsOf(old), [{ id: 0, name: 'Wallet 1' }]);
  assert.equal(addPhrase(old, second), 1);
  assert.equal(old.phrases.length, 1);
});

test('a wallet can start from a private key alone; the first recovery phrase added later becomes Wallet 1', () => {
  const raw = generatePrivateKey();
  const v = newKeyVault(cleanKey(raw));
  assert.equal(signerOf(v, 0).address, privateKeyToAccount(raw).address);
  assert.deepEqual(walletsOf(v), [], 'no recovery phrase yet');
  assert.deepEqual(publicAccounts(v).map((a) => [a.type, a.wallet]), [['key', null]]);
  assert.throws(() => addHdAccount(v, 0), /No such wallet/);
  assert.equal(addPhrase(v, TEST_PHRASE), 1);
  assert.deepEqual(walletsOf(v), [{ id: 0, name: 'Wallet 1' }]);
  assert.equal(signerOf(v, 1).address, '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
  assert.equal(addPhrase(v, 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'), 2);
  assert.deepEqual(walletsOf(v).map((w) => w.name), ['Wallet 1', 'Wallet 2']);
  assert.throws(() => addPhrase(v, TEST_PHRASE), /already in the wallet/);
});

test('keystore files (JSON): geth\'s format with scrypt and the pbkdf2 variant of the standard, built for this run; wrong password and bad files refused', async () => {
  // no key file is kept in the repository: each run builds its own from a random key (test/make-keystore.mjs)
  const files = { light: makeKeystore('correct horse 7'), standard: makeKeystore('correct horse 7', { kind: 'standard' }), pbkdf2: makeKeystore('correct horse 7', { kind: 'pbkdf2' }) };
  for (const [n, ks] of Object.entries(files)) {
    const r = await decryptKeystore(ks.json, 'correct horse 7');
    // the file carries the address; decryptKeystore refuses a key that does not belong to it
    assert.equal(r.address, ks.address, n);
    assert.equal(r.key, ks.key, n);
    await assert.rejects(decryptKeystore(ks.json, 'correct horse 8'), /Wrong password/, n);
  }
  // a file without an address (allowed by the standard) still opens, and gives the key it holds
  const bare = JSON.parse(files.pbkdf2.json);
  delete bare.address;
  assert.equal((await decryptKeystore(JSON.stringify(bare), 'correct horse 7')).key, files.pbkdf2.key);
  // the address written in the file must belong to the key
  const lying = JSON.parse(files.light.json);
  lying.address = 'f39fd6e51aad88f6f4ce6ab8827279cfffb92266';
  await assert.rejects(decryptKeystore(JSON.stringify(lying), 'correct horse 7'), /does not belong/);
  const light = JSON.parse(files.light.json);
  const variant = (f) => { const j = structuredClone(light); f(j); return JSON.stringify(j); };
  assert.throws(() => parseKeystore('not json'), /not a JSON file/);
  assert.throws(() => parseKeystore(JSON.stringify({ version: 1 })), /version 3/);
  assert.throws(() => parseKeystore(variant((j) => { j.crypto.cipher = 'aes-128-cbc'; })), /aes-128-ctr only/);
  assert.throws(() => parseKeystore(variant((j) => { j.crypto.kdfparams.n = 2 ** 22; })), /scrypt settings/, 'a work factor that would freeze the wallet');
  assert.throws(() => parseKeystore(variant((j) => { j.crypto.kdfparams.n = 1000; })), /scrypt settings/);
  assert.throws(() => parseKeystore(variant((j) => { j.crypto.kdf = 'argon2'; })), /not supported/);
  assert.throws(() => parseKeystore(variant((j) => { j.crypto.mac = 'zz'; })), /checksum/);
  assert.throws(() => parseKeystore('x'.repeat(70000)), /too large/);
  // geth writes "Crypto" in some versions
  const upper = variant((j) => { j.Crypto = j.crypto; delete j.crypto; });
  assert.equal((await decryptKeystore(upper, 'correct horse 7')).address, files.light.address);
});

test('signing: messages, typed data and transactions recover to the account', async () => {
  const account = signerOf(newVault(TEST_PHRASE), 0);
  const sig = await account.signMessage({ message: { raw: '0x68656c6c6f' } });
  assert.equal(await verifyMessage({ address: account.address, message: 'hello', signature: sig }), true);
  const typed = {
    domain: { name: 'Demo', version: '1', chainId: 69798, verifyingContract: '0x0000000000000000000000000000000000000001' },
    types: { Mail: [{ name: 'to', type: 'address' }, { name: 'note', type: 'string' }] },
    primaryType: 'Mail', message: { to: account.address, note: 'hi' },
  };
  assert.equal(await verifyTypedData({ address: account.address, ...typed, signature: await account.signTypedData(typed) }), true);
  const raw = await account.signTransaction({ chainId: 69798, type: 'eip1559', to: account.address, value: parseEther('1'), nonce: 0, gas: 21000n, maxFeePerGas: 10n, maxPriorityFeePerGas: 1n });
  assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), account.address);
});

test('networks: OysBio Chain (with its explorer and DeFi) plus Ethereum, L2s and BNB Chain read through their RPC', () => {
  assert.equal(networkById(69797).key, 'mainnet');
  assert.equal(networkById('69798').key, 'testnet');
  assert.equal(chainHex(NETWORKS.mainnet), '0x110a5');
  assert.deepEqual(Object.values(NETWORKS).map((n) => n.id), [69797, 69798, 1, 8453, 42161, 10, 56, 4663]);
  for (const n of Object.values(NETWORKS)) {
    assert.match(n.rpc, /^https:\/\/[a-z0-9.-]+(\/[a-z]+)?$/, n.key);
    assert.match(n.explorer, /^https:\/\//, n.key);
    assert.equal(!!n.oysbio, n.key === 'mainnet' || n.key === 'testnet', n.key);
  }
  for (const k of ['mainnet', 'testnet']) assert.match(NETWORKS[k].rpc, /^https:\/\/[a-z-]+\.oys\.bio$/);
  assert.equal(networkById(1).key, 'ethereum');
  assert.equal(networkById(56).symbol, 'BNB');
  assert.equal(networkById(137), null);
  assert.ok(!NETWORKS.ethereum.dex, 'OysBio DeFi exists only on OysBio Chain');
});

test('networks: custom RPCs and added networks are checked before use', () => {
  assert.equal(checkRpcUrl(' https://polygon-rpc.com/ '), 'https://polygon-rpc.com');
  assert.equal(checkRpcUrl('http://127.0.0.1:8545'), 'http://127.0.0.1:8545');
  assert.equal(checkRpcUrl('http://localhost:8545/'), 'http://localhost:8545');
  assert.throws(() => checkRpcUrl('http://rpc.example.com'), /https/);
  assert.throws(() => checkRpcUrl('ws://127.0.0.1:8546'), /https/);
  assert.throws(() => checkRpcUrl('javascript:alert(1)'), /https/);
  assert.throws(() => checkRpcUrl('https://user:pass@rpc.example.com'), /user name/);
  assert.throws(() => checkRpcUrl(''), /RPC address/);
  const n = checkCustomNetwork({ name: 'Polygon <b>', rpc: 'https://polygon-rpc.com', chainId: '0x89', symbol: 'pol', explorer: 'https://polygonscan.com/' });
  assert.deepEqual(n, { key: 'custom-137', id: 137, name: 'Polygon b', short: 'Polygon b', symbol: 'POL', rpc: 'https://polygon-rpc.com', explorer: 'https://polygonscan.com', testnet: false, custom: true });
  assert.equal(checkCustomNetwork({ name: 'Avalanche C-Chain Mainnet', rpc: 'https://api.avax.network/ext/bc/C/rpc', chainId: 43114, symbol: 'AVAX' }).short, 'Avalanche C-C…');
  assert.throws(() => checkCustomNetwork({ name: 'Fake', rpc: 'https://x.example', chainId: 1, symbol: 'ETH' }), /built into the wallet/);
  assert.throws(() => checkCustomNetwork({ name: 'Fake', rpc: 'https://x.example', chainId: 69797, symbol: 'OYS' }), /built into the wallet/);
  assert.throws(() => checkCustomNetwork({ name: 'X', rpc: 'https://x.example', chainId: 'abc', symbol: 'X' }), /chain ID/);
  assert.throws(() => checkCustomNetwork({ name: 'X', rpc: 'https://x.example', chainId: -5, symbol: 'X' }), /chain ID/);
  assert.throws(() => checkCustomNetwork({ name: '', rpc: 'https://x.example', chainId: 7, symbol: 'X' }), /network name/);
  assert.throws(() => checkCustomNetwork({ name: 'X', rpc: 'https://x.example', chainId: 7, symbol: 'TOO-LONG-SYM' }), /symbol/);
  assert.throws(() => checkCustomNetwork({ name: 'X', rpc: 'https://x.example', chainId: 7, symbol: 'X', explorer: 'http://scan.example' }), /explorer/);
  for (const fake of ['Base', 'base', 'OP Mainnet', 'BNB Chain', 'OysBio Chain', 'oysbio', 'Ethereum']) assert.throws(() => checkCustomNetwork({ name: fake, rpc: 'https://x.example', chainId: 7, symbol: 'X' }), /built into the wallet/, fake);
  // audit 3 Dec 2026: the same names with "Mainnet"/"Network" added, OysBio in any form, and lookalike letters
  for (const fake of ['Ethereum Mainnet', 'Base Network', 'Arbitrum', 'OysBio Mainnet', 'My OysBio', 'Robinhood Chain Mainnet']) assert.throws(() => checkCustomNetwork({ name: fake, rpc: 'https://x.example', chainId: 7, symbol: 'X' }), /built into the wallet/, fake);
  for (const fake of ['Еthereum', 'Basе', 'Base​', 'OуsBio']) assert.throws(() => checkCustomNetwork({ name: fake, rpc: 'https://x.example', chainId: 7, symbol: 'X' }), /Latin letters/, JSON.stringify(fake));
  for (const ok of ['Base Sepolia', 'Ethereum Classic', 'Polygon PoS', 'Avalanche C-Chain']) assert.equal(checkCustomNetwork({ name: ok, rpc: 'https://x.example', chainId: 7, symbol: 'X' }).name, ok);
  // a site may not point the wallet at a node on this computer; the user may
  assert.throws(() => checkCustomNetwork({ name: 'Dev', rpc: 'http://127.0.0.1:8545', chainId: 7, symbol: 'X' }, { fromSite: true }), /node on this computer/);
  assert.throws(() => checkCustomNetwork({ name: 'Dev', rpc: 'http://localhost:8545', chainId: 7, symbol: 'X' }, { fromSite: true }), /node on this computer/);
  assert.equal(checkCustomNetwork({ name: 'Dev', rpc: 'http://127.0.0.1:8545', chainId: 7, symbol: 'X' }).rpc, 'http://127.0.0.1:8545');
  // the list: built-in first, then the added ones; a changed RPC keeps the built-in one to go back to
  const all = allNetworks([n], { base: 'https://base.llamarpc.com' });
  assert.equal(all.length, Object.keys(NETWORKS).length + 1);
  assert.equal(networkByKey('custom-137', [n]).id, 137);
  const base = all.find((x) => x.key === 'base');
  assert.equal(base.rpc, 'https://base.llamarpc.com');
  assert.equal(base.rpcDefault, 'https://mainnet.base.org');
  assert.equal(base.rpcCustom, true);
  assert.equal(NETWORKS.base.rpc, 'https://mainnet.base.org', 'the built-in list itself is not changed');
  assert.equal(networkById(137, [n]).key, 'custom-137');
});

test('manifest: least privilege', () => {
  const m = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.ok(m.description.length <= 132, 'Chrome refuses a description above 132 characters');
  assert.deepEqual([...m.permissions].sort(), ['alarms', 'storage']);
  assert.ok(m.host_permissions.every((h) => /^https:\/\/[a-z-]+\.oys\.bio\/\*$/.test(h)));
  assert.ok(!('web_accessible_resources' in m));
  assert.match(m.content_security_policy.extension_pages, /script-src 'self'/);
  assert.ok(!/unsafe/.test(m.content_security_policy.extension_pages));
});

test('extension pages load images only from the wallet itself or inline data, and reach RPCs over https (http only on this computer)', () => {
  const csp = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'manifest.json'), 'utf8')).content_security_policy.extension_pages;
  assert.match(csp, /img-src 'self' data:;/);
  assert.match(csp, /connect-src https: http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*;/);
  assert.ok(!/connect-src[^;]*\bhttp:(?!\/\/(localhost|127\.0\.0\.1))/.test(csp), 'no plain http to other hosts');
  assert.ok(!/connect-src[^;]*\b(\*|wss?:)[\s;]/.test(csp));
});

test('network picker: every built-in network other than OysBio has its own logo, bundled as a 96 px PNG', () => {
  const icons = path.join(HERE, '..', 'src', 'icons');
  const popup = fs.readFileSync(path.join(HERE, '..', 'src', 'popup.js'), 'utf8');
  const listed = (popup.match(/const LOGO = new Set\(\[([^\]]*)\]\)/) || [])[1] || '';
  for (const n of Object.values(NETWORKS).filter((x) => !x.oysbio)) {
    const f = path.join(icons, `chain-${n.key}.png`);
    assert.ok(fs.existsSync(f), `logo of ${n.name} missing: icons/chain-${n.key}.png`);
    const b = fs.readFileSync(f);
    assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${n.name}: not a PNG`);
    assert.equal(b.readUInt32BE(16), 96, `${n.name}: width`);
    assert.equal(b.readUInt32BE(20), 96, `${n.name}: height`);
    assert.ok(listed.includes(`'${n.key}'`), `${n.name} is not in the popup's LOGO list`);
  }
});

// 0.7.0: values in money. The list of coins and currencies and the money maths are the app's own files, and every
// built-in network other than OysBio Chain is in that list with the same chain id.
test('the price list and money maths are the app\'s own files (full project only)', (t) => {
  const app = path.join(HERE, '..', '..', 'explorer', 'web', 'src', 'lib');
  if (!fs.existsSync(app)) return t.skip('explorer not in this checkout');
  for (const f of ['market-assets.json', 'portfolio-core.js']) {
    const mine = fs.readFileSync(path.join(HERE, '..', 'src', 'core', f), 'utf8').replace(/\r/g, '');
    assert.equal(mine, fs.readFileSync(path.join(app, f), 'utf8').replace(/\r/g, ''), f);
  }
});

test('every built-in network other than OysBio Chain has its coin priced, with the same chain id', async () => {
  const market = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'core', 'market-assets.json'), 'utf8'));
  const { priceKeyOf, valueOf, money, fiatOf } = await import('../src/core/portfolio-core.js');
  for (const n of Object.values(NETWORKS)) {
    if (n.oysbio || n.testnet) continue;
    const c = market.chains.find((x) => x.key === n.key);
    assert.ok(c, `${n.key} in market-assets.json`);
    assert.equal(c.chainId, n.id, `${n.key} chain id`);
    assert.ok(market.coins[priceKeyOf(market, n.key, null)], `${n.key} coin price`);
  }
  const px = { fiat: { usd: 1, idr: 16000 }, assets: { eth: { usd: 2000, change24h: 1 } } };
  assert.equal(money(valueOf(0.5, 'eth', px, 'idr').value, fiatOf(market, 'idr')), 'Rp 16,000,000');
});
