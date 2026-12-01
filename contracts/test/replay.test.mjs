import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData, keccak256, parseEther, serializeTransaction, parseSignature, hexToBigInt, encodeAbiParameters, concat, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, sign } from 'viem/accounts';
import { startChain } from './devchain.mjs';
import { SAFE_ABI, FACTORY_ABI, setupData, safeTxTypedData, packSignatures, execCall } from '../../explorer/web/src/lib/multisig-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const vend = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'vendor', 'safe-1.4.1', `${n}.json`), 'utf8'));
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const keys = Array.from({ length: 5 }, () => generatePrivateKey());
const results = { startedAt: new Date().toISOString(), checks: [] };
let A;
let B;

async function deployRaw(C, bytecode, args = []) {
  const hash = await C.wallets[0].deployContract({ abi: [], bytecode, args });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return r.contractAddress;
}
async function sendRaw(C, raw) {
  return C.pub.request({ method: 'eth_sendRawTransaction', params: [raw] }).then((h) => ({ ok: true, hash: h }), (e) => ({ ok: false, message: e.details || e.shortMessage || e.message }));
}
const note = (name, detail) => results.checks.push({ name, detail: String(detail).slice(0, 300) });

before(async () => {
  A = await startChain({ port: 32796, chainId: 69789, keys });
  B = await startChain({ port: 32798, chainId: 69788, keys });
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'replay.json'), JSON.stringify(results, null, 2) + '\n');
  await Promise.all([A && A.stop(), B && B.stop()]);
});

test('a transaction signed for one chain is refused by the other (EIP-155); the same one twice is refused', async () => {
  const acct = privateKeyToAccount(keys[1]);
  const fees = { maxFeePerGas: parseEther('0.00000001'), maxPriorityFeePerGas: 1_000_000_000n, gas: 21000n };
  const nonceA = await A.pub.getTransactionCount({ address: acct.address });
  const rawA = await acct.signTransaction({ chainId: 69789, to: acct.address, value: 1n, nonce: nonceA, type: 'eip1559', ...fees });
  const onB = await sendRaw(B, rawA);
  assert.equal(onB.ok, false);
  assert.match(onB.message, /chain id|invalid sender/i);
  note('EIP-1559 tx for chain A sent to chain B', onB.message);
  const legacyA = await acct.signTransaction({ chainId: 69789, to: acct.address, value: 1n, nonce: nonceA, gas: 21000n, gasPrice: parseEther('0.00000001'), type: 'legacy' });
  const legacyOnB = await sendRaw(B, legacyA);
  assert.equal(legacyOnB.ok, false);
  note('legacy EIP-155 tx for chain A sent to chain B', legacyOnB.message);
  const first = await sendRaw(A, rawA);
  assert.equal(first.ok, true, 'control: it runs on its own chain');
  await A.pub.waitForTransactionReceipt({ hash: first.hash });
  const again = await sendRaw(A, rawA);
  assert.equal(again.ok, false);
  assert.match(again.message, /nonce too low|already known/i);
  note('same tx again on chain A', again.message);
});

test('a transaction without a chain ID (pre-EIP-155) is refused', async () => {
  const acct = privateKeyToAccount(keys[2]);
  const nonce = await A.pub.getTransactionCount({ address: acct.address });
  const unsigned = serializeTransaction({ to: acct.address, value: 1n, nonce, gas: 21000n, gasPrice: parseEther('0.00000001'), type: 'legacy' });
  const sig = await sign({ hash: keccak256(unsigned), privateKey: keys[2] });
  const raw = serializeTransaction({ to: acct.address, value: 1n, nonce, gas: 21000n, gasPrice: parseEther('0.00000001'), type: 'legacy' }, { r: sig.r, s: sig.s, v: sig.yParity === 0 ? 27n : 28n });
  const res = await sendRaw(A, raw);
  assert.equal(res.ok, false);
  assert.match(res.message, /replay-protected|EIP-155/i);
  note('unprotected legacy tx', res.message);
});

test('Safe at the same address on both chains: signatures for chain A do not work on chain B', async () => {
  const deployed = {};
  for (const C of [A, B]) {
    const d = {};
    for (const n of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler']) d[n] = await deployRaw(C, vend(n).bytecode);
    deployed[C.chain.id] = d;
  }
  assert.deepEqual(deployed[69789], deployed[69788], 'same addresses on both chains');
  const d = deployed[69789];
  const owners = [privateKeyToAccount(keys[3]), privateKeyToAccount(keys[4])];
  const initializer = setupData({ owners: owners.map((o) => o.address), threshold: 2, fallbackHandler: d.CompatibilityFallbackHandler });
  const safes = {};
  for (const C of [A, B]) {
    const hash = await C.wallets[0].writeContract({ address: d.SafeProxyFactory, abi: FACTORY_ABI, functionName: 'createProxyWithNonce', args: [d.SafeL2, initializer, 42n] });
    const r = await C.pub.waitForTransactionReceipt({ hash });
    safes[C.chain.id] = '0x' + r.logs.find((l) => l.address.toLowerCase() === d.SafeProxyFactory.toLowerCase()).topics[1].slice(26);
    const fund = await C.wallets[0].sendTransaction({ to: safes[C.chain.id], value: parseEther('10') });
    await C.pub.waitForTransactionReceipt({ hash: fund });
  }
  assert.equal(safes[69789].toLowerCase(), safes[69788].toLowerCase(), 'same Safe address on both chains');
  const safe = safes[69789];
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const tx = { to, value: parseEther('1'), data: '0x', nonce: 0n };
  const td = safeTxTypedData({ chainId: 69789, safe, tx });
  const sigs = await Promise.all(owners.map(async (o) => ({ owner: o.address, signature: await o.signTypedData(td) })));
  const { signatures } = packSignatures(sigs, { threshold: 2 });
  const c = execCall({ safe, tx, signatures });
  const onB = await B.pub.call({ account: B.wallets[1].account, to: c.to, data: c.data }).then(() => 'ran', (e) => String(e.shortMessage || e.message));
  assert.match(onB, /GS026|revert/i);
  note('Safe tx for chain A executed on chain B', onB);
  const okA = await A.wallets[1].sendTransaction({ to: c.to, data: c.data });
  assert.equal((await A.pub.waitForTransactionReceipt({ hash: okA })).status, 'success', 'control: runs on chain A');
  assert.equal(await A.pub.getBalance({ address: to }), parseEther('1'));
  assert.equal(await B.pub.getBalance({ address: to }), 0n);
  const twice = await A.pub.call({ account: A.wallets[1].account, to: c.to, data: c.data }).then(() => 'ran', (e) => String(e.shortMessage || e.message));
  assert.match(twice, /GS026|revert/i, 'and not twice on chain A');
  note('Safe tx again on chain A', twice);
});

test('ERC-2612 permit signed for chain A is refused on chain B (token at the same address)', async () => {
  const T = art('PermitToken');
  const tokens = {};
  for (const C of [A, B]) tokens[C.chain.id] = await deployRaw(C, T.bytecode);
  assert.equal(tokens[69789], tokens[69788]);
  const token = tokens[69789];
  const owner = privateKeyToAccount(keys[3]);
  const spender = privateKeyToAccount(keys[4]).address;
  const domain = { name: 'Permit Token', version: '1', chainId: 69789, verifyingContract: token };
  const types = { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] };
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const message = { owner: owner.address, spender, value: 1000n, nonce: 0n, deadline };
  const sig = parseSignature(await owner.signTypedData({ domain, types, primaryType: 'Permit', message }));
  const data = encodeFunctionData({ abi: T.abi, functionName: 'permit', args: [owner.address, spender, 1000n, deadline, Number(sig.v), sig.r, sig.s] });
  const onB = await B.pub.call({ account: B.wallets[0].account, to: token, data }).then(() => 'ran', (e) => String(e.shortMessage || e.message));
  assert.match(onB, /revert|ERC2612InvalidSigner/i);
  note('permit for chain A used on chain B', onB);
  const okA = await A.wallets[0].sendTransaction({ to: token, data });
  assert.equal((await A.pub.waitForTransactionReceipt({ hash: okA })).status, 'success', 'control: permit works on chain A');
  const twice = await A.pub.call({ account: A.wallets[0].account, to: token, data }).then(() => 'ran', (e) => String(e.shortMessage || e.message));
  assert.match(twice, /revert/i, 'nonce used: no second permit');
  note('permit again on chain A', twice);
});
