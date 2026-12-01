import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress, parseEther, parseEventLogs, zeroAddress, zeroHash, encodeFunctionData } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from './devchain.mjs';
import { SAFE_ABI, FACTORY_ABI, createSafeCall, safeTxTypedData, packSignatures, execCall } from '../../explorer/web/src/lib/multisig-core.js';
import {
  TIMELOCK_ABI, PAUSABLE_ABI, ROLES, actions, scheduleTx, executeTx, cancelTx, operationId, saltOf, decodeTimelockTx,
  describeAction, operationStatus, explainGovernanceError,
} from '../../explorer/web/src/lib/governance-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V = path.resolve(HERE, '..', 'vendor', 'safe-1.4.1');
const vend = (n) => JSON.parse(fs.readFileSync(path.join(V, `${n}.json`), 'utf8'));
const art = (n) => JSON.parse(fs.readFileSync(path.resolve(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const RESULTS = path.resolve(HERE, '..', 'results');
const DELAY = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let C, D, owners, guardian, outsider;
let safe, timelock, ms;
const results = { startedAt: new Date().toISOString(), delaySeconds: DELAY, checks: [] };
const note = (name, detail = '') => results.checks.push({ name, detail });

async function deploy(a, args = [], wallet = D) {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return getAddress(r.contractAddress);
}
async function send(wallet, { to, data = '0x', value = 0n, gas }) {
  const hash = await wallet.sendTransaction({ to, data, value, ...(gas ? { gas } : {}) });
  return C.pub.waitForTransactionReceipt({ hash });
}
async function reason(wallet, { to, data, value = 0n }) {
  try {
    await C.pub.call({ account: typeof wallet === 'string' ? wallet : wallet.account, to, data, value });
  } catch (e) {
    return explainGovernanceError(e) || e.shortMessage || e.message;
  }
  return null;
}
async function safeExec({ to, data, value = 0n }, signers = owners.slice(0, 2)) {
  const nonce = await C.pub.readContract({ address: safe, abi: SAFE_ABI, functionName: 'nonce' });
  const tx = { to, value, data, operation: 0, nonce };
  const sigs = [];
  for (const w of signers) sigs.push({ owner: w.account.address, signature: await w.account.signTypedData(safeTxTypedData({ chainId: C.chain.id, safe, tx })) });
  const { signatures } = packSignatures(sigs, { threshold: 2 });
  const c = execCall({ safe, tx, signatures });
  const r = await send(outsider, { ...c, gas: 1_500_000n });
  const ok = r.status === 'success' && parseEventLogs({ abi: SAFE_ABI, logs: r.logs, eventName: 'ExecutionSuccess' }).length === 1;
  return { r, ok };
}

before(async () => {
  C = await startChain({ accounts: 7, port: 32804 });
  D = C.wallets[0];
  owners = C.wallets.slice(1, 4);
  guardian = C.wallets[4];
  outsider = C.wallets[5];
  const addr = {};
  for (const n of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler']) addr[n] = await deploy(vend(n));
  const c = createSafeCall({ factory: addr.SafeProxyFactory, singleton: addr.SafeL2, fallbackHandler: addr.CompatibilityFallbackHandler, owners: owners.map((w) => w.account.address), threshold: 2, saltNonce: 1n });
  const r = await send(D, c);
  safe = getAddress(parseEventLogs({ abi: FACTORY_ABI, logs: r.logs, eventName: 'ProxyCreation' })[0].args.proxy);
  timelock = await deploy(art('OysBioTimelock'), [BigInt(DELAY), [safe], [guardian.account.address], [zeroAddress], zeroAddress]);
  ms = await deploy(art('OysBioMultiSenderV2'), [timelock, guardian.account.address]);
  await send(D, { to: timelock, value: parseEther('100') });
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'governance.json'), JSON.stringify({ ...results, safe, timelock, multiSenderV2: ms }, null, 2) + '\n');
  if (C) await C.stop();
});

test('timelock roles: the Safe proposes and cancels, the guardian only cancels, anyone executes, no admin but the timelock', async () => {
  const has = (role, a) => C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'hasRole', args: [ROLES[role], a] });
  assert.equal(await has('PROPOSER', safe), true);
  assert.equal(await has('CANCELLER', safe), true);
  assert.equal(await has('CANCELLER', guardian.account.address), true);
  assert.equal(await has('PROPOSER', guardian.account.address), false, 'the guardian cannot queue');
  assert.equal(await has('EXECUTOR', zeroAddress), true, 'open executor role');
  assert.equal(await has('DEFAULT_ADMIN', timelock), true, 'self-administered');
  for (const w of [D, ...owners, guardian, outsider]) assert.equal(await has('DEFAULT_ADMIN', w.account.address), false);
  assert.equal(await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'getMinDelay' }), BigInt(DELAY));
  assert.equal(await C.pub.getBalance({ address: timelock }), parseEther('100'), 'the timelock holds the treasury');
  note('roles', 'proposer+canceller = Safe, canceller = guardian, executor = anyone, admin = timelock only');
});

test('a proposal: the Safe queues a payment, nobody can run it early, anyone runs it after the delay', async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const action = actions.sendNative({ to, amount: '7' });
  assert.equal(describeAction(action).text, `Send 7 OYS to ${to}`);
  const salt = saltOf('Grant: 7 OYS, 2026-11-22');
  const q = scheduleTx({ timelock, action, salt, delay: DELAY });
  const dec = decodeTimelockTx(q, timelock);
  assert.equal(dec.kind, 'schedule');
  assert.equal(dec.id, q.id);
  assert.equal(q.id, await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'hashOperation', args: [action.target, action.value, action.data, zeroHash, salt] }), 'local id = contract id');

  assert.match(await reason(outsider, q), /does not have the role/);
  assert.match(await reason(guardian, q), /does not have the role/);
  const short = scheduleTx({ timelock, action, salt, delay: DELAY - 1 });
  assert.match(await reason(safe, short), /shorter than the timelock minimum/, 'the timelock refuses the Safe');
  const { r: rShort, ok: okShort } = await safeExec(short);
  assert.equal(okShort, false);
  assert.equal(rShort.status, 'reverted', 'the Safe transaction reverts (GS013), nothing is queued');
  assert.equal(await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'getTimestamp', args: [short.id] }), 0n);

  const { r, ok } = await safeExec(q);
  assert.equal(ok, true);
  const ev = parseEventLogs({ abi: TIMELOCK_ABI, logs: r.logs, eventName: 'CallScheduled' })[0];
  assert.equal(ev.args.id, q.id);
  assert.equal(ev.args.delay, BigInt(DELAY));
  const block = await C.pub.getBlock({ blockNumber: r.blockNumber });
  const ts = await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'getTimestamp', args: [q.id] });
  assert.equal(ts, block.timestamp + BigInt(DELAY), 'ready time = queue time + delay');
  assert.equal(operationStatus({ timestamp: ts, now: block.timestamp }), 'queued');

  const x = executeTx({ timelock, action, salt });
  const early = await send(outsider, { ...x, gas: 300_000n });
  assert.equal(early.status, 'reverted');
  assert.equal(await C.pub.getBalance({ address: to }), 0n);

  await sleep((DELAY + 1) * 1000);
  const run = await send(outsider, { ...x, gas: 300_000n });
  assert.equal(run.status, 'success', 'anyone runs it after the delay');
  assert.equal(parseEventLogs({ abi: TIMELOCK_ABI, logs: run.logs, eventName: 'CallExecuted' })[0].args.id, q.id);
  assert.equal(await C.pub.getBalance({ address: to }), parseEther('7'));
  assert.equal(await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'getTimestamp', args: [q.id] }), 1n, 'done');
  const again = await send(outsider, { ...x, gas: 300_000n });
  assert.equal(again.status, 'reverted', 'runs once');
  note('proposal', `queued at block ${r.blockNumber}, early run reverted, executed by an outsider after ${DELAY} s, second run reverted`);
});

test('cancel: the guardian (or the Safe) cancels a queued operation; it can never run', async () => {
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const action = actions.sendNative({ to, amount: '50' });
  const salt = saltOf('Suspicious payment');
  const q = scheduleTx({ timelock, action, salt, delay: DELAY });
  await safeExec(q);
  const c = cancelTx({ timelock, id: q.id });
  assert.equal(decodeTimelockTx(c, timelock).kind, 'cancel');
  assert.match(await reason(outsider, c), /does not have the role/);
  const r = await send(guardian, { ...c, gas: 200_000n });
  assert.equal(r.status, 'success');
  assert.equal(parseEventLogs({ abi: TIMELOCK_ABI, logs: r.logs, eventName: 'Cancelled' })[0].args.id, q.id);
  await sleep((DELAY + 1) * 1000);
  const run = await send(outsider, { ...executeTx({ timelock, action, salt }), gas: 300_000n });
  assert.equal(run.status, 'reverted');
  assert.equal(await C.pub.getBalance({ address: to }), 0n);
  note('cancel', 'guardian cancelled; execution after the delay reverted; 50 OYS stayed in the timelock');
});

test('the delay and the roles change only through the timelock itself (full delay)', async () => {
  const direct = { to: timelock, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'updateDelay', args: [1n] }) };
  assert.match(await reason(outsider, direct), /Only the timelock itself/);
  assert.match(await reason(safe, direct), /Only the timelock itself/, 'not even the Safe can change it directly');
  const { ok } = await safeExec(direct);
  assert.equal(ok, false);
  const grant = { to: timelock, data: encodeFunctionData({ abi: TIMELOCK_ABI, functionName: 'grantRole', args: [ROLES.PROPOSER, outsider.account.address] }) };
  assert.match(await reason(outsider, grant), /does not have the role/);
  const action = actions.updateDelay({ timelock, seconds: DELAY + 2 });
  assert.match(describeAction(action).text, /Change the timelock delay to/);
  const salt = saltOf('Delay change');
  await safeExec(scheduleTx({ timelock, action, salt, delay: DELAY }));
  await sleep((DELAY + 1) * 1000);
  const run = await send(outsider, { ...executeTx({ timelock, action, salt }), gas: 300_000n });
  assert.equal(run.status, 'success');
  assert.equal(await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'getMinDelay' }), BigInt(DELAY + 2));
  note('self-administration', 'updateDelay and grantRole refused directly; updateDelay ran through a proposal');
});

test('emergency pause: the guardian pauses Multi-Send V2 at once, cannot unpause; the timelock unpauses', async () => {
  const MS = art('OysBioMultiSenderV2');
  const read = (fn) => C.pub.readContract({ address: ms, abi: PAUSABLE_ABI, functionName: fn });
  assert.equal(await read('admin'), timelock);
  assert.equal(await read('guardian'), guardian.account.address);
  const recips = [privateKeyToAccount(generatePrivateKey()).address];
  const disperse = { to: ms, data: encodeFunctionData({ abi: MS.abi, functionName: 'disperseNativeEqual', args: [zeroHash, recips, 1n] }), value: 1n };
  assert.equal(await reason(outsider, disperse), null, 'works before the pause');
  const pause = { to: ms, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'pause' }) };
  assert.match(await reason(outsider, pause), /Only the guardian or the admin/);
  const p = await send(guardian, pause);
  assert.equal(p.status, 'success');
  assert.equal(parseEventLogs({ abi: PAUSABLE_ABI, logs: p.logs, eventName: 'Paused' })[0].args.by, guardian.account.address);
  assert.equal(await read('paused'), true);
  assert.equal(await reason(outsider, disperse), 'The contract is paused.');
  const failed = await send(outsider, { ...disperse, gas: 200_000n });
  assert.equal(failed.status, 'reverted');
  assert.equal(await C.pub.getBalance({ address: recips[0] }), 0n);
  for (const fn of ['unpause']) assert.match(await reason(guardian, { to: ms, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: fn }) }), /Only the admin/);
  assert.match(await reason(guardian, { to: ms, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'setGuardian', args: [outsider.account.address] }) }), /Only the admin/);
  assert.match(await reason(guardian, { to: ms, data: encodeFunctionData({ abi: PAUSABLE_ABI, functionName: 'transferAdmin', args: [guardian.account.address] }) }), /Only the admin/);
  const action = actions.unpause({ contract: ms });
  assert.equal(describeAction(action, { names: { [ms.toLowerCase()]: 'Multi-Send V2' } }).text, 'Unpause Multi-Send V2');
  const salt = saltOf('Unpause Multi-Send after review');
  await safeExec(scheduleTx({ timelock, action, salt, delay: DELAY + 2 }));
  await sleep((DELAY + 3) * 1000);
  const u = await send(outsider, { ...executeTx({ timelock, action, salt }), gas: 300_000n });
  assert.equal(u.status, 'success');
  assert.equal(await read('paused'), false);
  const ok = await send(outsider, { ...disperse, gas: 300_000n });
  assert.equal(ok.status, 'success');
  assert.equal(await C.pub.getBalance({ address: recips[0] }), 1n);
  assert.equal(await C.pub.getBalance({ address: ms }), 0n, 'never holds funds');
  note('pause', 'guardian paused at once; disperse reverted; guardian could not unpause/setGuardian/transferAdmin; timelock proposal unpaused');
});

test('Multi-Send V2 keeps the version 1 interface and adds only the pause functions', () => {
  const v1 = art('OysBioMultiSender').abi.filter((x) => x.type === 'function').map((x) => x.name);
  const v2 = art('OysBioMultiSenderV2').abi.filter((x) => x.type === 'function').map((x) => x.name);
  for (const f of v1) assert.ok(v2.includes(f), f);
  assert.deepEqual(v2.filter((f) => !v1.includes(f)).sort(), ['admin', 'guardian', 'pause', 'paused', 'setGuardian', 'transferAdmin', 'unpause']);
  assert.ok(!art('OysBioMultiSenderV2').abi.some((x) => x.type === 'receive' || x.type === 'fallback'));
});

test('operation ids match the contract for batches too', async () => {
  const a = actions.sendNative({ to: outsider.account.address, amount: '1' });
  const b = actions.pause({ contract: ms });
  const salt = saltOf('batch');
  const local = (await import('../../explorer/web/src/lib/governance-core.js')).batchOperationId({ targets: [a.target, b.target], values: [a.value, b.value], payloads: [a.data, b.data], salt });
  const onchain = await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'hashOperationBatch', args: [[a.target, b.target], [a.value, b.value], [a.data, b.data], zeroHash, salt] });
  assert.equal(local, onchain);
  assert.equal(operationId({ ...a, salt }), await C.pub.readContract({ address: timelock, abi: TIMELOCK_ABI, functionName: 'hashOperation', args: [a.target, a.value, a.data, zeroHash, salt] }));
});
