import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeEventLog, encodeFunctionData, getAddress, keccak256, parseEventLogs, parseUnits, stringToHex, toFunctionSelector } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';
import { checkRows, parseList, mergeDuplicates, planBatches, callFor, batchIdOf, checkReceipt, explainRevert, toUnits } from '../../explorer/web/src/lib/multisend-core.js';

const ART = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const V2 = process.env.MULTISENDER_VERSION === '2';
const MS_NAME = V2 ? 'OysBioMultiSenderV2' : 'OysBioMultiSender';
const MS = art(MS_NAME);
const RESULTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'results');

let C;
let S;
let ms;
const gas = {};

const newAddrs = (n) => Array.from({ length: n }, () => privateKeyToAccount(generatePrivateKey()).address);
const bid = (s) => keccak256(stringToHex(s));

async function deploy(name, args = [], { value = 0n, wallet = S } = {}) {
  const a = art(name);
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', `deploy ${name}`);
  return r.contractAddress;
}
async function send(fn, args, { value = 0n, wallet = S, gasLimit } = {}) {
  const hash = await wallet.writeContract({ address: ms, abi: MS.abi, functionName: fn, args, value, ...(gasLimit ? { gas: gasLimit } : {}) });
  return C.pub.waitForTransactionReceipt({ hash });
}
async function tx(address, abi, fn, args, { value = 0n, wallet = S } = {}) {
  const hash = await wallet.writeContract({ address, abi, functionName: fn, args, value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', fn);
  return r;
}
async function revertOf(fn, args, { value = 0n, wallet = S } = {}) {
  try {
    await C.pub.simulateContract({ address: ms, abi: MS.abi, functionName: fn, args, value, account: wallet.account });
  } catch (e) {
    let x = e;
    while (x && !x.data && x.cause) x = x.cause;
    if (x && x.data && x.data.errorName) return { name: x.data.errorName, args: x.data.args || [] };
    return { name: 'unknown', message: e.shortMessage || e.message };
  }
  return { name: null };
}
async function sendExpectFail(fn, args, opts = {}) {
  const r = await send(fn, args, { ...opts, gasLimit: 3_000_000n });
  assert.equal(r.status, 'reverted');
  return r;
}
const bal = (a) => C.pub.getBalance({ address: a });
const tbal = (token, a) => C.pub.readContract({ address: token, abi: art('MockERC20').abi, functionName: 'balanceOf', args: [a] });

before(async () => {
  C = await startChain({ accounts: 4 });
  S = C.wallets[0];
  ms = await deploy(MS_NAME, V2 ? [C.wallets[2].account.address, C.wallets[3].account.address] : []);
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, V2 ? 'unit-gas-v2.json' : 'unit-gas.json'), JSON.stringify(gas, (k, v) => (typeof v === 'bigint' ? Number(v) : v), 2));
  if (C) await C.stop();
});

test('native OYS, equal amounts: every recipient gets the amount, events, contract keeps nothing', async () => {
  const to = newAddrs(5);
  const before = await bal(S.account.address);
  const r = await send('disperseNativeEqual', [bid('ne'), to, oys(1.5)], { value: oys(7.5) });
  assert.equal(r.status, 'success');
  for (const a of to) assert.equal(await bal(a), oys(1.5));
  assert.equal(await bal(ms), 0n);
  const spent = before - (await bal(S.account.address));
  assert.equal(spent, oys(7.5) + r.gasUsed * r.effectiveGasPrice);
  const logs = parseEventLogs({ abi: MS.abi, logs: r.logs });
  assert.equal(logs.filter((l) => l.eventName === 'Dispersed').length, 5);
  const d = logs.find((l) => l.eventName === 'Dispersed');
  assert.deepEqual([d.args.batchId, d.args.sender, d.args.recipient, d.args.token, d.args.amount], [bid('ne'), S.account.address, to[0], '0x0000000000000000000000000000000000000000', oys(1.5)]);
  const b = logs.find((l) => l.eventName === 'BatchDispersed');
  assert.equal(b.args.recipients, 5n);
  assert.equal(b.args.total, oys(7.5));
  assert.ok(checkReceipt(r, { contract: ms, batchId: bid('ne'), sender: S.account.address, token: null, count: 5, total: oys(7.5) }).ok);
  gas.nativeEqual5 = r.gasUsed;
});

test('native OYS, custom amounts', async () => {
  const to = newAddrs(4);
  const amounts = [oys(1), oys(0.001), oys(250), 1n];
  const total = amounts.reduce((s, v) => s + v, 0n);
  const r = await send('disperseNativeVariable', [bid('nv'), to, amounts], { value: total });
  assert.equal(r.status, 'success');
  for (let i = 0; i < 4; i++) assert.equal(await bal(to[i]), amounts[i]);
  assert.equal(await bal(ms), 0n);
});

let token;
test('ERC-20, equal and custom amounts: tokens go straight from sender to recipients, allowance used exactly', async () => {
  token = await deploy('MockERC20', ['Test USD', 'TUSD', 6]);
  const T = art('MockERC20').abi;
  await tx(token, T, 'mint', [S.account.address, parseUnits('1000000', 6)]);
  const to = newAddrs(6);
  await tx(token, T, 'approve', [ms, parseUnits('60', 6)]);
  const r1 = await send('disperseTokenEqual', [bid('te'), token, to, parseUnits('10', 6)]);
  assert.equal(r1.status, 'success');
  for (const a of to) assert.equal(await tbal(token, a), parseUnits('10', 6));
  assert.equal(await tbal(token, ms), 0n);
  assert.equal(await C.pub.readContract({ address: token, abi: T, functionName: 'allowance', args: [S.account.address, ms] }), 0n);
  const amounts = [parseUnits('1.5', 6), parseUnits('2', 6), 1n];
  await tx(token, T, 'approve', [ms, parseUnits('3.5', 6) + 1n]);
  const r2 = await send('disperseTokenVariable', [bid('tv'), token, to.slice(0, 3), amounts]);
  assert.equal(r2.status, 'success');
  assert.equal(await tbal(token, to[0]), parseUnits('11.5', 6));
  assert.equal(await tbal(token, to[2]), parseUnits('10', 6) + 1n);
  const ev = parseEventLogs({ abi: MS.abi, logs: r2.logs }).filter((l) => l.eventName === 'Dispersed');
  assert.equal(ev.length, 3);
  assert.equal(ev[0].args.token, getAddress(token));
  gas.tokenEqual6 = r1.gasUsed;
});

test('USDT-style token without a return value works (SafeERC20)', async () => {
  const nr = await deploy('NoReturnToken');
  const A = art('NoReturnToken').abi;
  await tx(nr, A, 'mint', [S.account.address, 1000n]);
  await tx(nr, A, 'approve', [ms, 30n]);
  const to = newAddrs(3);
  const r = await send('disperseTokenEqual', [bid('nr'), nr, to, 10n]);
  assert.equal(r.status, 'success');
  for (const a of to) assert.equal(await C.pub.readContract({ address: nr, abi: A, functionName: 'balanceOf', args: [a] }), 10n);
});

test('duplicate recipients are paid once per entry (the page blocks or merges them first)', async () => {
  const [a, b] = newAddrs(2);
  const r = await send('disperseNativeEqual', [bid('dup'), [a, b, a], oys(1)], { value: oys(3) });
  assert.equal(r.status, 'success');
  assert.equal(await bal(a), oys(2));
});

test('invalid input is rejected with a clear error', async () => {
  const to = newAddrs(2);
  const Z = '0x0000000000000000000000000000000000000000';
  const cases = [
    ['disperseNativeEqual', [bid('x'), [], oys(1)], 0n, 'NoRecipients'],
    ['disperseNativeEqual', [bid('x'), [to[0], Z], oys(1)], oys(2), 'InvalidRecipient'],
    ['disperseNativeEqual', [bid('x'), [to[0], ms], oys(1)], oys(2), 'InvalidRecipient'],
    ['disperseNativeEqual', [bid('x'), to, 0n], 0n, 'ZeroAmount'],
    ['disperseNativeEqual', [bid('x'), to, oys(1)], oys(1), 'ValueMismatch'],
    ['disperseNativeEqual', [bid('x'), to, oys(1)], oys(3), 'ValueMismatch'],
    ['disperseNativeVariable', [bid('x'), to, [oys(1)]], oys(1), 'LengthMismatch'],
    ['disperseNativeVariable', [bid('x'), to, [oys(1), 0n]], oys(1), 'ZeroAmount'],
    ['disperseTokenEqual', [bid('x'), Z, to, 1n], 0n, 'InvalidToken'],
    ['disperseTokenEqual', [bid('x'), to[0], to, 1n], 0n, 'InvalidToken'],
    ['disperseTokenVariable', [bid('x'), token, to, [1n, 0n]], 0n, 'ZeroAmount'],
  ];
  for (const [fn, args, value, want] of cases) {
    const got = await revertOf(fn, args, { value });
    assert.equal(got.name, want, `${fn} ${want}`);
  }
  const ir = await revertOf('disperseNativeVariable', [bid('x'), [to[0], Z], [oys(1), oys(1)]], { value: oys(2) });
  assert.deepEqual(ir.args, [1n, Z]);
  await sendExpectFail('disperseNativeEqual', [bid('x'), [to[0], Z], oys(1)], { value: oys(2) });
  assert.equal(await bal(to[0]), 0n);
});

test('overflowing totals revert (checked arithmetic)', async () => {
  const to = newAddrs(2);
  const max = 2n ** 256n - 1n;
  const got = await revertOf('disperseTokenEqual', [bid('o'), token, to, max]);
  assert.notEqual(got.name, null);
  const got2 = await revertOf('disperseNativeVariable', [bid('o'), to, [max, 1n]], { value: 1n });
  assert.notEqual(got2.name, null);
});

test('insufficient balance and allowance', async () => {
  const T = art('MockERC20').abi;
  const poor = C.wallets[1];
  const to = newAddrs(2);
  const t2 = await deploy('MockERC20', ['Poor', 'POOR', 18]);
  await tx(t2, T, 'mint', [poor.account.address, 5n], {});
  await tx(t2, T, 'approve', [ms, 100n], { wallet: poor });
  const b = await revertOf('disperseTokenEqual', [bid('b'), t2, to, 3n], { wallet: poor });
  assert.deepEqual([b.name, b.args], ['InsufficientBalance', [6n, 5n]]);
  await tx(t2, T, 'mint', [poor.account.address, 100n], {});
  await tx(t2, T, 'approve', [ms, 4n], { wallet: poor });
  const a = await revertOf('disperseTokenEqual', [bid('a'), t2, to, 3n], { wallet: poor });
  assert.deepEqual([a.name, a.args], ['InsufficientAllowance', [6n, 4n]]);
  const rich = await bal(poor.account.address);
  await assert.rejects(
    poor.writeContract({ address: ms, abi: MS.abi, functionName: 'disperseNativeEqual', args: [bid('n'), to, rich], value: rich * 2n, gas: 200000n }),
    /insufficient funds/i,
  );
});

test('a token transfer that fails reverts the whole batch', async () => {
  const R = art('RevertingToken').abi;
  const rt = await deploy('RevertingToken');
  const to = newAddrs(3);
  await tx(rt, R, 'mint', [S.account.address, 1000n]);
  await tx(rt, R, 'approve', [ms, 30n]);
  await tx(rt, R, 'setBlocked', [to[2]]);
  await sendExpectFail('disperseTokenEqual', [bid('rt'), rt, to, 10n]);
  for (const a of to) assert.equal(await C.pub.readContract({ address: rt, abi: R, functionName: 'balanceOf', args: [a] }), 0n);

  const F = art('FalseReturnToken').abi;
  const ft = await deploy('FalseReturnToken');
  await tx(ft, F, 'mint', [S.account.address, 1000n]);
  await tx(ft, F, 'approve', [ms, 30n]);
  await tx(ft, F, 'setBlocked', [to[1]]);
  const e = await revertOf('disperseTokenEqual', [bid('ft'), ft, to, 10n]);
  assert.equal(e.name, 'SafeERC20FailedOperation');
  await sendExpectFail('disperseTokenEqual', [bid('ft'), ft, to, 10n]);
  assert.equal(await C.pub.readContract({ address: ft, abi: F, functionName: 'balanceOf', args: [to[0]] }), 0n);
});

test('a recipient that rejects OYS reverts the whole batch', async () => {
  const rej = await deploy('RejectingRecipient');
  const to = newAddrs(2);
  const e = await revertOf('disperseNativeEqual', [bid('rj'), [to[0], rej, to[1]], oys(1)], { value: oys(3) });
  assert.deepEqual([e.name, e.args], ['NativeTransferFailed', [1n, getAddress(rej)]]);
  await sendExpectFail('disperseNativeEqual', [bid('rj'), [to[0], rej, to[1]], oys(1)], { value: oys(3) });
  assert.equal(await bal(to[0]), 0n);
  assert.equal(await bal(ms), 0n);
});

test('reentrancy: a recipient calling back in is refused by the guard', async () => {
  const RR = art('ReentrantRecipient').abi;
  const guardSel = toFunctionSelector('ReentrancyGuardReentrantCall()');
  const soft = await deploy('ReentrantRecipient', [ms, false], { value: 10n });
  const other = newAddrs(1)[0];
  const r = await send('disperseNativeEqual', [bid('re1'), [soft, other], oys(1)], { value: oys(2) });
  assert.equal(r.status, 'success');
  assert.equal(await C.pub.readContract({ address: soft, abi: RR, functionName: 'reentered' }), false);
  assert.equal((await C.pub.readContract({ address: soft, abi: RR, functionName: 'lastError' })).slice(0, 10), guardSel);
  assert.equal(await bal(soft), oys(1) + 10n);
  assert.equal(await bal(other), oys(1));
  assert.equal(await bal(ms), 0n);
  const hard = await deploy('ReentrantRecipient', [ms, true], { value: 10n });
  const e = await revertOf('disperseNativeEqual', [bid('re2'), [hard], oys(1)], { value: oys(1) });
  assert.equal(e.name, 'NativeTransferFailed');
  const RT = art('ReentrantToken').abi;
  const evil = await deploy('ReentrantToken');
  await tx(evil, RT, 'mint', [S.account.address, 1000n]);
  await tx(evil, RT, 'approve', [ms, 1000n]);
  await tx(evil, RT, 'arm', [ms]);
  const r2 = await send('disperseTokenEqual', [bid('re3'), evil, newAddrs(2), 5n]);
  assert.equal(r2.status, 'success');
  assert.equal(await C.pub.readContract({ address: evil, abi: RT, functionName: 'reentered' }), false);
  assert.equal((await C.pub.readContract({ address: evil, abi: RT, functionName: 'lastError' })).slice(0, 10), guardSel);
});

test('the contract keeps no funds and has no admin functions', async () => {
  const names = MS.abi.filter((x) => x.type === 'function').map((x) => x.name).sort();
  const pauseOnly = V2 ? ['admin', 'guardian', 'pause', 'paused', 'setGuardian', 'transferAdmin', 'unpause'] : [];
  assert.deepEqual(names, ['NATIVE', 'VERSION', 'disperseNativeEqual', 'disperseNativeVariable', 'disperseTokenEqual', 'disperseTokenVariable', ...pauseOnly].sort());
  assert.ok(!MS.abi.some((x) => x.type === 'receive' || x.type === 'fallback'));
  await assert.rejects(S.sendTransaction({ to: ms, value: oys(1), gas: 100000n }).then((h) => C.pub.waitForTransactionReceipt({ hash: h })).then((r) => {
    if (r.status !== 'success') throw new Error('reverted');
  }));
  const data = encodeFunctionData({ abi: MS.abi, functionName: 'disperseTokenEqual', args: [bid('np'), token, newAddrs(1), 1n] });
  const h = await S.sendTransaction({ to: ms, data, value: 1n, gas: 300000n });
  assert.equal((await C.pub.waitForTransactionReceipt({ hash: h })).status, 'reverted');
  assert.equal(await bal(ms), 0n);
});

test('list parsing and checks (shared with the Multi-Send page)', () => {
  const rows = parseList('address,amount\n0x52908400098527886E0F7030069857D2E4169EE7,1.5\n0x8617e340b3d01fa5f11f306f4090fd50e238070d;2\n\nnot-an-address,1\n0x0000000000000000000000000000000000000000,1\n0x52908400098527886e0f7030069857d2e4169ee7,0\n0x52908400098527886E0F7030069857D2E4169Ee7,1\n# comment\n0x8617E340B3D01FA5F11F306F4090FD50E238070D\t1.1234567');
  assert.equal(rows.length, 7);
  const c = checkRows(rows, { mode: 'custom', decimals: 6, contract: ms });
  const errs = c.rows.map((r) => r.errors.join('|'));
  assert.equal(errs[0], '');
  assert.equal(errs[1], '');
  assert.match(errs[2], /Not a valid address/);
  assert.match(errs[3], /Zero address/);
  assert.match(errs[4], /greater than 0/);
  assert.match(errs[4], /Duplicate of row 1/);
  assert.match(errs[5], /Checksum/);
  assert.match(errs[6], /At most 6 decimals/);
  assert.match(errs[6], /Duplicate of row 2/);
  assert.equal(c.ok, false);
  const merged = mergeDuplicates(parseList('0x8617e340b3d01fa5f11f306f4090fd50e238070d,1\n0x8617E340B3D01FA5F11F306F4090FD50E238070D,2.5'), { mode: 'custom', decimals: 18 });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].amount, '3.5');
  assert.equal(toUnits('0.000001', 6).value, 1n);
  assert.equal(toUnits('1,5', 18).error, 'Amount must be a number like 12.5');
  assert.match(explainRevert('0x' + 'deadbeef').message, /fail/);
});

test('large list: gas-based batching, one transaction per batch, all recipients paid', async () => {
  const n = 1200;
  const rows = checkRows(newAddrs(n).map((a) => ({ address: a, amount: '' })), { mode: 'equal', decimals: 18, equalAmount: '0.01', contract: ms }).rows;
  const job = 'unit-large';
  const block = await C.pub.getBlock();
  const estimate = (start, end) => {
    const c = callFor({ native: true, mode: 'equal', rows, start, end, batchId: batchIdOf(job, 0) });
    return C.pub.estimateGas({ account: S.account, to: ms, data: c.data, value: c.value });
  };
  const batches = await planBatches({ count: n, estimate, blockGasLimit: block.gasLimit, maxBlockShare: 0.25, headroom: 1.2 });
  assert.ok(batches.length >= 2, `expected several batches, got ${batches.length}`);
  assert.equal(batches[batches.length - 1].end, n);
  const hashes = new Set();
  for (const b of batches) {
    assert.ok(Number(b.gasLimit) <= Number(block.gasLimit) * 0.25, 'batch within the safety margin');
    const id = batchIdOf(job, b.index);
    const c = callFor({ native: true, mode: 'equal', rows, start: b.start, end: b.end, batchId: id });
    const h = await S.sendTransaction({ to: ms, data: c.data, value: c.value, gas: b.gasLimit });
    hashes.add(h);
    const r = await C.pub.waitForTransactionReceipt({ hash: h });
    const chk = checkReceipt(r, { contract: ms, batchId: id, sender: S.account.address, token: null, count: c.count, total: c.total });
    assert.ok(chk.ok, chk.reason);
    assert.ok(r.gasUsed <= b.gasLimit);
    gas[`batch${b.index}`] = { recipients: c.count, gasEstimate: b.gasEstimate, gasUsed: r.gasUsed, gasLimit: b.gasLimit };
  }
  assert.equal(hashes.size, batches.length);
  for (const i of [0, 599, 1199]) assert.equal(await bal(rows[i].address), oys(0.01));
  const first = await C.pub.waitForTransactionReceipt({ hash: [...hashes][0] });
  assert.equal(checkReceipt(first, { contract: ms, batchId: batchIdOf(job, 1), sender: S.account.address, token: null, count: batches[0].end, total: 0n }).ok, false);
  assert.equal(checkReceipt({ ...first, status: 'reverted' }, { contract: ms, batchId: batchIdOf(job, 0), sender: S.account.address, token: null, count: batches[0].end, total: oys(0.01) * BigInt(batches[0].end) }).ok, false);
});
