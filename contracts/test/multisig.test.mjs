import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress, keccak256, parseEther, parseEventLogs, parseUnits, zeroAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from './devchain.mjs';
import {
  SAFE_ABI, FACTORY_ABI, ERC20_ABI, SENTINEL, checkOwners, createSafeCall, predictSafeAddress, normalizeTx, safeTxTypedData, safeTxHash,
  signerOf, normalizeSignature, packSignatures, execCall, templates, describeTx, explainSafeError, prevOwner, typedDataJson,
} from '../../explorer/web/src/lib/multisig-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V = path.resolve(HERE, '..', 'vendor', 'safe-1.4.1');
const vend = (n) => JSON.parse(fs.readFileSync(path.join(V, `${n}.json`), 'utf8'));
const PROV = JSON.parse(fs.readFileSync(path.join(V, 'PROVENANCE.json'), 'utf8'));
const MOCK = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'artifacts', 'MockERC20.json'), 'utf8'));

let C, D, owners, outsider;
const addr = {};
let safe;

async function deployRaw(name, art) {
  const hash = await D.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [] });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', `deploy ${name}`);
  return r.contractAddress;
}
async function send(wallet, { to, data, value = 0n }) {
  const hash = await wallet.sendTransaction({ to, data, value });
  return C.pub.waitForTransactionReceipt({ hash });
}
const read = (address, functionName, args = []) => C.pub.readContract({ address, abi: SAFE_ABI, functionName, args });
async function sign(account, tx, s = safe) {
  return account.signTypedData(safeTxTypedData({ chainId: C.chain.id, safe: s, tx }));
}
async function exec(wallet, tx, sigs, { threshold, executor } = {}) {
  const { signatures } = packSignatures(sigs, { threshold, executor });
  const c = execCall({ safe, tx, signatures });
  await C.pub.call({ account: wallet.account, to: c.to, data: c.data });
  return send(wallet, c);
}

before(async () => {
  C = await startChain({ accounts: 6, port: 32784 });
  D = C.wallets[0];
  owners = C.wallets.slice(1, 4);
  outsider = C.wallets[4];
});
after(() => C && C.stop());

test('vendored Safe 1.4.1 deploys on OysBio with the canonical runtime code', async () => {
  for (const n of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly']) {
    addr[n] = await deployRaw(n, vend(n));
    const code = await C.pub.getCode({ address: addr[n] });
    assert.equal(keccak256(code), PROV.contracts[n].runtimeCodeHash, `${n} runtime code = Safe canonical`);
  }
  assert.equal(await C.pub.readContract({ address: addr.SafeL2, abi: SAFE_ABI, functionName: 'VERSION' }), '1.4.1');
});

test('owner list checks', () => {
  const [a, b] = owners.map((w) => w.account.address);
  assert.deepEqual(checkOwners([a, b, ''], 2).errors, []);
  assert.match(checkOwners([a, a.toLowerCase()], 1).errors[0], /twice/);
  assert.match(checkOwners([a], 2).errors[0], /threshold/);
  assert.match(checkOwners(['0x123'], 1).errors[0], /not an address/);
  assert.match(checkOwners([SENTINEL], 1).errors[0], /cannot be an owner/);
});

test('create a 2-of-3 Safe at the predicted address', async () => {
  const list = owners.map((w) => w.account.address);
  const saltNonce = 7n;
  const c = createSafeCall({ factory: addr.SafeProxyFactory, singleton: addr.SafeL2, fallbackHandler: addr.CompatibilityFallbackHandler, owners: list, threshold: 2, saltNonce });
  const code = await C.pub.readContract({ address: addr.SafeProxyFactory, abi: FACTORY_ABI, functionName: 'proxyCreationCode' });
  const predicted = predictSafeAddress({ factory: addr.SafeProxyFactory, singleton: addr.SafeL2, initializer: c.initializer, saltNonce, proxyCreationCode: code });
  const r = await send(outsider, c);
  const ev = parseEventLogs({ abi: FACTORY_ABI, logs: r.logs, eventName: 'ProxyCreation' })[0];
  safe = getAddress(ev.args.proxy);
  assert.equal(safe, predicted);
  assert.deepEqual((await read(safe, 'getOwners')).map((a) => getAddress(a)), list);
  assert.equal(await read(safe, 'getThreshold'), 2n);
  assert.equal(await read(safe, 'nonce'), 0n);
  const slot0 = await C.pub.getStorageAt({ address: safe, slot: '0x0' });
  assert.equal(getAddress('0x' + slot0.slice(-40)), getAddress(addr.SafeL2), 'singleton in slot 0');
  await assert.rejects(send(outsider, c), 'same owners + salt cannot be created twice');
});

test('receive OYS, then send with 2 of 3 signatures', async () => {
  await send(D, { to: safe, value: parseEther('100') });
  assert.equal(await C.pub.getBalance({ address: safe }), parseEther('100'));
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const tx = { ...templates.sendNative({ to, amount: '5' }), nonce: 0n };
  assert.equal(describeTx({ safe, tx }).text, `Send 5 OYS to ${to}`);
  const s1 = await sign(owners[0].account, tx);
  const s2 = await sign(owners[1].account, tx);
  assert.equal(await signerOf({ chainId: C.chain.id, safe, tx, signature: s2 }), owners[1].account.address);
  assert.equal(safeTxHash({ chainId: C.chain.id, safe, tx }), await read(safe, 'getTransactionHash', [tx.to, tx.value, '0x', 0, 0n, 0n, 0n, zeroAddress, zeroAddress, 0n]), 'local EIP-712 hash = contract hash');
  const r = await exec(outsider, tx, [{ owner: owners[1].account.address, signature: s2 }, { owner: owners[0].account.address, signature: s1 }]);
  assert.equal(parseEventLogs({ abi: SAFE_ABI, logs: r.logs, eventName: 'ExecutionSuccess' }).length, 1);
  assert.equal(await C.pub.getBalance({ address: to }), parseEther('5'));
  assert.equal(await read(safe, 'nonce'), 1n);
});

test('refused: too few signatures, outsider signature, replay, unsorted signatures, failed inner call', async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const tx = { ...templates.sendNative({ to, amount: '1' }), nonce: 1n };
  const s1 = await sign(owners[0].account, tx);
  const s2 = await sign(owners[1].account, tx);
  const sx = await sign(outsider.account, tx);
  await assert.rejects(exec(outsider, tx, [{ owner: owners[0].account.address, signature: s1 }], { threshold: 2 }), (e) => /GS020/.test(explainSafeError(e) || e.message));
  await assert.rejects(exec(outsider, tx, [{ owner: owners[0].account.address, signature: s1 }, { owner: outsider.account.address, signature: sx }]), (e) => /GS026/.test(explainSafeError(e)));
  const pairs = [[owners[0].account.address, s1], [owners[1].account.address, s2]].sort((a, b) => (a[0].toLowerCase() < b[0].toLowerCase() ? 1 : -1));
  const unsorted = '0x' + pairs.map(([, s]) => normalizeSignature(s).slice(2)).join('');
  const c = execCall({ safe, tx, signatures: unsorted });
  await assert.rejects(C.pub.call({ account: outsider.account, to: c.to, data: c.data }), (e) => /GS026/.test(explainSafeError(e)));
  const old = { ...templates.sendNative({ to, amount: '1' }), nonce: 0n };
  const o1 = await sign(owners[0].account, old);
  const o2 = await sign(owners[1].account, old);
  await assert.rejects(exec(outsider, tx, [{ owner: owners[0].account.address, signature: o1 }, { owner: owners[1].account.address, signature: o2 }]), (e) => /GS026/.test(explainSafeError(e)));
  const big = { ...templates.sendNative({ to, amount: '1000' }), nonce: 1n };
  const b1 = await sign(owners[0].account, big);
  const b2 = await sign(owners[1].account, big);
  await assert.rejects(exec(outsider, big, [{ owner: owners[0].account.address, signature: b1 }, { owner: owners[1].account.address, signature: b2 }]), (e) => /GS013/.test(explainSafeError(e)));
  assert.equal(await read(safe, 'nonce'), 1n);
});

test('an owner who executes counts as a signer without signing (approved by sender)', async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const tx = { ...templates.sendNative({ to, amount: '2' }), nonce: 1n };
  const s1 = await sign(owners[0].account, tx);
  const r = await exec(owners[2], tx, [{ owner: owners[0].account.address, signature: s1 }], { threshold: 2, executor: owners[2].account.address });
  assert.equal(r.status, 'success');
  assert.equal(await C.pub.getBalance({ address: to }), parseEther('2'));
  assert.equal(await read(safe, 'nonce'), 2n);
});

test('ERC-20 transfer from the Safe', async () => {
  const hash = await D.deployContract({ abi: MOCK.abi, bytecode: MOCK.bytecode, args: ['Test USD', 'tUSD', 6] });
  const token = (await C.pub.waitForTransactionReceipt({ hash })).contractAddress;
  await C.pub.waitForTransactionReceipt({ hash: await D.writeContract({ address: token, abi: MOCK.abi, functionName: 'mint', args: [safe, parseUnits('1000', 6)] }) });
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const tx = { ...templates.sendToken({ token, to, amount: '12.5', decimals: 6 }), nonce: 2n };
  assert.equal(describeTx({ safe, tx, tokens: { [token.toLowerCase()]: { symbol: 'tUSD', decimals: 6 } } }).text, `Send 12.5 tUSD to ${to}`);
  await exec(outsider, tx, [{ owner: owners[0].account.address, signature: await sign(owners[0].account, tx) }, { owner: owners[2].account.address, signature: await sign(owners[2].account, tx) }]);
  assert.equal(await C.pub.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [to] }), parseUnits('12.5', 6));
});

test('owner management: add owner, change threshold, replace and remove owner', async () => {
  const s = (tx, ws) => Promise.all(ws.map(async (w) => ({ owner: w.account.address, signature: await sign(w.account, tx) })));
  const fourth = C.wallets[5].account.address;
  let tx = { ...templates.addOwner({ safe, owner: fourth, threshold: 2 }), nonce: 3n };
  assert.match(describeTx({ safe, tx }).text, /^Add owner/);
  await exec(outsider, tx, await s(tx, [owners[0], owners[1]]));
  assert.equal((await read(safe, 'getOwners')).length, 4);
  tx = { ...templates.changeThreshold({ safe, threshold: 3 }), nonce: 4n };
  await exec(outsider, tx, await s(tx, [owners[0], owners[1]]));
  assert.equal(await read(safe, 'getThreshold'), 3n);
  let list = (await read(safe, 'getOwners')).map((a) => getAddress(a));
  const fresh = privateKeyToAccount(generatePrivateKey()).address;
  tx = { ...templates.replaceOwner({ safe, owners: list, oldOwner: owners[1].account.address, newOwner: fresh }), nonce: 5n };
  await exec(outsider, tx, await s(tx, [owners[0], owners[1], owners[2]]));
  list = (await read(safe, 'getOwners')).map((a) => getAddress(a));
  assert.ok(list.includes(fresh) && !list.includes(owners[1].account.address));
  tx = { ...templates.removeOwner({ safe, owners: list, owner: fresh, threshold: 2 }), nonce: 6n };
  assert.equal(prevOwner(list, list[0]), SENTINEL);
  await exec(outsider, tx, await s(tx, [owners[0], owners[2], C.wallets[5]]));
  assert.equal((await read(safe, 'getOwners')).length, 3);
  assert.equal(await read(safe, 'getThreshold'), 2n);
});

test('core: delegatecall, refunds and malformed input are refused; wallet JSON and v 0/1 signatures', async () => {
  const to = owners[0].account.address;
  assert.throws(() => normalizeTx({ to, value: 0, data: '0x', operation: 1, nonce: 0 }), /delegatecall/);
  assert.throws(() => normalizeTx({ to, value: 0, data: '0x', gasPrice: 1, nonce: 0 }), /gasPrice/);
  assert.throws(() => normalizeTx({ to: '0x12', nonce: 0 }), /recipient/);
  assert.throws(() => normalizeTx({ to, data: '0xzz', nonce: 0 }), /hex/);
  const j = JSON.parse(typedDataJson(safeTxTypedData({ chainId: C.chain.id, safe, tx: { to, value: 5n, data: '0x', nonce: 9n } })));
  assert.equal(j.message.value, '5');
  assert.equal(j.types.EIP712Domain.length, 2);
  const tx = { to, value: 1n, data: '0x', nonce: 9n };
  const sig = await sign(owners[0].account, tx);
  const v01 = sig.slice(0, 130) + (parseInt(sig.slice(130), 16) - 27).toString(16).padStart(2, '0');
  assert.equal(await signerOf({ chainId: C.chain.id, safe, tx, signature: v01 }), owners[0].account.address);
  assert.equal(explainSafeError(new Error('execution reverted: GS026')), 'A signer is not an owner, or the signatures are not sorted. (GS026)');
});
