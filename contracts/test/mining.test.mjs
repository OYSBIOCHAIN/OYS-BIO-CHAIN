// OysBioMining on a real OysBio node: solutions found with the same mining core the explorer and the
// command-line miner use, rewards, relay fees, replay and redirect protection, epochs, retargeting,
// halving, the pool limit, pause/withdraw, reentrancy and the bounded replay records.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeAbiParameters, encodeDeployData, keccak256, parseEventLogs, toFunctionSelector } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';
import { createSearch, solutionDigest } from '../../explorer/web/src/lib/mining-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(HERE, '..', 'artifacts');
const RESULTS = path.resolve(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const M = art('OysBioMining');
const R = art('MiningReentrant');
const REJ = art('RejectingRecipient');
const ZERO = '0x0000000000000000000000000000000000000000';
const TWO256 = 1n << 256n;
const gas = {};
const results = [];

let C;
let S; // deployer, admin, submitter
let G; // guardian
let X; // third party

const newAddr = () => privateKeyToAccount(generatePrivateKey()).address;
const hex = (n) => '0x' + crypto.randomBytes(n).toString('hex');
const head = async () => Number(await C.pub.getBlockNumber());
async function tick(n = 1) {
  for (let i = 0; i < n; i++) {
    const hash = await S.sendTransaction({ to: S.account.address, value: 0n });
    await C.pub.waitForTransactionReceipt({ hash });
  }
}
function errorName(e) {
  for (let x = e; x; x = x.cause) {
    const d = typeof x.data === 'string' ? x.data : x.data && typeof x.data.data === 'string' ? x.data.data : null;
    if (d && d.startsWith('0x') && d.length >= 10) {
      try {
        return decodeErrorResult({ abi: M.abi, data: d }).errorName;
      } catch {
        return d.slice(0, 10);
      }
    }
    if (x.data && x.data.errorName) return x.data.errorName;
  }
  return 'unknown: ' + (e.shortMessage || e.message);
}

const BASE = {
  startBlock: 0n, epochBlocks: 20n, targetPerEpoch: 4n, maxPerEpoch: 8n,
  initialTarget: TWO256 / 256n, maxTarget: TWO256 / 16n, baseReward: oys(1), durationEpochs: 100000n, maxRelayFeeBps: 1000n, maxBoostBps: 30000n, freeDailyCap: 0n,
};
async function deploy(cfg = {}, value = oys(100), admin = S.account.address, guardian = G.account.address) {
  const hash = await S.deployContract({ abi: M.abi, bytecode: M.bytecode, args: [admin, guardian, { ...BASE, ...cfg }], value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return r.contractAddress;
}
async function deployError(cfg, admin = S.account.address, guardian = G.account.address) {
  try {
    await C.pub.call({ account: S.account, data: encodeDeployData({ abi: M.abi, bytecode: M.bytecode, args: [admin, guardian, { ...BASE, ...cfg }] }) });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
const read = (address, functionName, args = []) => C.pub.readContract({ address, abi: M.abi, functionName, args });
async function work(address) {
  const [e, challenge, target, solved, reward, lastBlock] = await read(address, 'work');
  return { e, challenge, target, solved, reward, lastBlock };
}
/** Waits until at least `room` blocks are left in the current epoch, so the next txs stay in it. */
async function roomInEpoch(address, room) {
  const w = await work(address);
  const h = await head();
  if (Number(w.lastBlock) - h < room) await tick(Number(w.lastBlock) - h + 1);
}
/** Finds `count` solutions for the current epoch. */
function mine(w, { beneficiary, feeRecipient = ZERO, feeBps = 0 }, count = 1, target = w.target) {
  const search = createSearch({ challenge: w.challenge, beneficiary, feeRecipient, feeBps, target, prefix: hex(24) });
  const out = [];
  while (out.length < count) for (const f of search.run(4096)) out.push({ e: w.e, beneficiary, feeRecipient, feeBps, nonce: BigInt(f.nonce), digest: f.digest });
  return out.slice(0, count);
}
const args = (s) => [s.e, s.beneficiary, s.feeRecipient, s.feeBps, s.nonce];
async function submit(address, s, wallet = S) {
  const hash = await wallet.writeContract({ address, abi: M.abi, functionName: 'submit', args: args(s), gas: 500_000n });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', 'submit');
  return r;
}
async function submitError(address, s, wallet = S) {
  try {
    await C.pub.simulateContract({ address, abi: M.abi, functionName: 'submit', args: args(s), account: wallet.account });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
async function callError(address, functionName, fargs, wallet) {
  try {
    await C.pub.simulateContract({ address, abi: M.abi, functionName, args: fargs, account: wallet.account });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
function record(id, ok, note) {
  results.push({ id, ok, note });
}

// The contract's retarget rule, written out independently.
function retargetModel({ old, solved, elapsed, fullAtOffset, cfg }) {
  let n = solved * 10000n;
  if (fullAtOffset != null) n = (n * cfg.epochBlocks) / (fullAtOffset + 1n);
  const expected = cfg.targetPerEpoch * 10000n * elapsed;
  let t;
  if (n * 4n <= expected) t = old > cfg.maxTarget / 4n ? cfg.maxTarget : old * 4n;
  else if (n >= expected * 4n) t = old / 4n;
  else t = (old * expected) / n;
  if (t > cfg.maxTarget) t = cfg.maxTarget;
  return t === 0n ? 1n : t;
}

before(async () => {
  C = await startChain({ port: 32796, accounts: 4 });
  [S, G, X] = C.wallets;
  await tick();
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'mining-gas.json'), JSON.stringify(gas, null, 2) + '\n');
  fs.writeFileSync(path.join(RESULTS, 'mining.json'), JSON.stringify({ date: new Date().toISOString(), passed: results.filter((r) => r.ok).length, results }, null, 2) + '\n');
  if (C) await C.stop();
});

test('constructor refuses zero addresses and unsafe settings', async () => {
  assert.equal(await deployError({}, ZERO), 'ZeroAddress');
  assert.equal(await deployError({}, undefined, ZERO), 'ZeroAddress');
  assert.equal(await deployError({ epochBlocks: 9n }), 'BadConfig');
  assert.equal(await deployError({ epochBlocks: 121n }), 'BadConfig', 'two epochs must fit in the BLOCKHASH window');
  assert.equal(await deployError({ targetPerEpoch: 0n }), 'BadConfig');
  assert.equal(await deployError({ maxPerEpoch: 3n }), 'BadConfig', 'cap below the target rate');
  assert.equal(await deployError({ maxTarget: TWO256 / 2n }), 'BadConfig', 'max target must leave room for the 4x step');
  assert.equal(await deployError({ initialTarget: TWO256 / 8n }), 'BadConfig', 'initial target above max');
  assert.equal(await deployError({ initialTarget: 0n }), 'BadConfig');
  assert.equal(await deployError({ baseReward: 0n }), 'BadConfig');
  assert.equal(await deployError({ maxBoostBps: 9999n }), 'BadConfig');
  assert.equal(await deployError({ maxBoostBps: 50001n }), 'BadConfig');
  assert.equal(await deployError({ durationEpochs: 0n }), 'BadConfig');
  assert.equal(await deployError({ maxRelayFeeBps: 2001n }), 'BadConfig');
  assert.equal(await deployError({ startBlock: 1n }), 'BadConfig', 'start in the past');
  assert.equal(await deployError({}), null);
  record('constructor', true, '15 refusals');
});

test('work() before the start, and the challenge comes from the seed block hash', async () => {
  const h = await head();
  const m = await deploy({ startBlock: BigInt(h + 6) });
  try {
    await read(m, 'work');
    assert.fail('work() before start');
  } catch (e) {
    assert.equal(errorName(e), 'NotStarted');
  }
  await tick(6);
  const w = await work(m);
  assert.equal(w.e, 0n);
  const seed = (await C.pub.getBlock({ blockNumber: BigInt(h + 5) })).hash;
  const expected = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }], [seed, m, BigInt(C.chain.id), 0n]));
  assert.equal(w.challenge, expected);
  assert.equal(w.lastBlock, BigInt(h + 6 + 20 - 1));
  assert.equal(w.reward, oys(1));
  const s = { challenge: hex(32), beneficiary: newAddr(), feeRecipient: newAddr(), feeBps: 123, nonce: 99n };
  assert.equal(await read(m, 'hashOf', [s.challenge, s.beneficiary, s.feeRecipient, s.feeBps, s.nonce]), solutionDigest(s), 'mining core = hashOf');
  record('challenge', true, 'seed block hash, hashOf = mining core');
});

test('a solution pays the beneficiary; a relayed one pays the relay fee; both are recorded', async () => {
  const m = await deploy();
  await roomInEpoch(m, 4);
  const w = await work(m);
  const B = newAddr();
  const [s1] = mine(w, { beneficiary: B });
  const r1 = await submit(m, s1, X);
  gas.submitFirst = Number(r1.gasUsed);
  assert.equal(await C.pub.getBalance({ address: B }), oys(1), 'full reward, the submitter does not matter');
  const ev = parseEventLogs({ abi: M.abi, logs: r1.logs, eventName: 'Mined' })[0].args;
  assert.equal(ev.beneficiary, B);
  assert.equal(ev.reward, oys(1));
  assert.equal(ev.fee, 0n);
  assert.equal(ev.digest, s1.digest);

  const Rl = newAddr();
  const [s2] = mine(w, { beneficiary: B, feeRecipient: Rl, feeBps: 500 });
  const r2 = await submit(m, s2, X);
  gas.submitRelayed = Number(r2.gasUsed);
  assert.equal(await C.pub.getBalance({ address: Rl }), oys(0.05));
  assert.equal(await C.pub.getBalance({ address: B }), oys(1.95));
  assert.equal(await read(m, 'minedBy', [B]), oys(1.95));
  assert.equal(await read(m, 'solutionsBy', [B]), 2n);
  assert.equal(await read(m, 'totalSolutions'), 2n);
  assert.equal(await read(m, 'totalPaid'), oys(2));
  assert.equal((await work(m)).solved, 20000n, 'weight of two unboosted solutions');
  record('pay', true, `gas ${gas.submitFirst} solo, ${gas.submitRelayed} relayed`);
});

test('nobody can redirect a solution: another beneficiary, relayer or fee breaks the hash; a replay is refused', async () => {
  const m = await deploy({ initialTarget: TWO256 >> 16n });
  await roomInEpoch(m, 8);
  const w = await work(m);
  const B = newAddr();
  const Rl = newAddr();
  const [s] = mine(w, { beneficiary: B, feeRecipient: Rl, feeBps: 200 });
  assert.equal(await submitError(m, { ...s, beneficiary: X.account.address }), 'AboveTarget');
  assert.equal(await submitError(m, { ...s, feeRecipient: X.account.address }), 'AboveTarget');
  assert.equal(await submitError(m, { ...s, feeBps: 1000 }), 'AboveTarget', 'a relayer cannot raise its fee');
  assert.equal(await submitError(m, { ...s, feeBps: 0, feeRecipient: ZERO }), 'AboveTarget');
  await submit(m, s);
  assert.equal(await submitError(m, s), 'AlreadySubmitted');
  assert.equal(await submitError(m, { ...s, feeBps: 1001 }), 'FeeTooHigh');
  assert.equal(await submitError(m, { ...s, feeRecipient: ZERO }), 'FeeWithoutRecipient');
  assert.equal(await submitError(m, { ...s, beneficiary: ZERO }), 'ZeroAddress');
  record('redirect', true, 'beneficiary/relayer/fee bound to the hash, replay refused');
});

test('a solution of the previous epoch is still accepted; two epochs back is stale', async () => {
  const m = await deploy({ maxTarget: TWO256 / 16n, initialTarget: TWO256 / 16n });
  await roomInEpoch(m, 3);
  const w0 = await work(m);
  const [a, b] = mine(w0, { beneficiary: newAddr() }, 2);
  await tick(Number(w0.lastBlock) - (await head()) + 1);
  const w1 = await work(m);
  assert.equal(w1.e, w0.e + 1n);
  assert.ok(BigInt(a.digest) <= w1.target, 'target unchanged at max');
  await submit(m, a);
  await tick(20);
  assert.equal(await submitError(m, b), 'StaleEpoch');
  record('epochs', true, 'grace of one epoch');
});

test('an epoch pays at most maxPerEpoch solutions', async () => {
  const m = await deploy({ epochBlocks: 60n, targetPerEpoch: 2n, maxPerEpoch: 3n, initialTarget: TWO256 / 16n });
  await roomInEpoch(m, 10);
  const w = await work(m);
  const sols = mine(w, { beneficiary: newAddr() }, 4);
  for (const s of sols.slice(0, 3)) await submit(m, s);
  assert.equal(await submitError(m, sols[3]), 'EpochFull');
  assert.ok((await read(m, 'epochFullAt')) > 0n);
  record('cap', true, 'EpochFull after 3');
});

test('difficulty follows the solution rate (independent model of the rule, 4x step limit, early-full epochs)', async () => {
  const cfg = { ...BASE, epochBlocks: 40n, targetPerEpoch: 2n, maxPerEpoch: 6n, initialTarget: TWO256 / 64n, maxTarget: TWO256 / 16n };
  const m = await deploy(cfg);
  let checked = 0;
  const step = async (n, skipEpochs = 0) => {
    await roomInEpoch(m, n + 3);
    const before = await work(m);
    const sols = mine(before, { beneficiary: newAddr() }, n);
    let fullAt = null;
    for (const s of sols) {
      const r = await submit(m, s);
      if ((await read(m, 'epochWeight')) === cfg.maxPerEpoch * 10000n) fullAt = r.blockNumber;
    }
    const epochStart = (await read(m, 'startBlock')) + before.e * cfg.epochBlocks;
    const last = before.lastBlock;
    await tick(Number(last) - (await head()) + 1 + skipEpochs * Number(cfg.epochBlocks));
    const after = await work(m);
    const expect = retargetModel({ old: before.target, solved: BigInt(n), elapsed: after.e - before.e, fullAtOffset: fullAt == null ? null : fullAt - epochStart, cfg });
    assert.equal(after.target, expect, `after ${n} solutions, ${skipEpochs} empty epochs`);
    checked++;
    return { before: before.target, after: after.target };
  };
  const a = await step(2);
  assert.equal(a.after, a.before, 'on target: unchanged');
  const b = await step(1);
  assert.equal(b.after, b.before * 2n, 'half the rate: twice as easy');
  const c = await step(6);
  assert.ok(c.after < c.before, 'cap reached early: harder');
  assert.ok(c.after >= c.before / 4n, 'at most 4x per step');
  const d = await step(3, 2);
  assert.ok(d.after > d.before, 'empty epochs make it easier');
  const e = await step(1, 3);
  assert.equal(e.after, cfg.maxTarget < e.before * 4n ? cfg.maxTarget : e.before * 4n, 'capped at 4x and at maxTarget');
  record('retarget', true, `${checked} retargets equal the model`);
});

test('every solution pays the same base reward, limited by the pool; an empty pool refuses', async () => {
  const m = await deploy({ baseReward: oys(1) }, oys(1.5));
  for (const e of [0n, 1n, 500n, 99999n]) assert.equal(await read(m, 'rewardOf', [e]), oys(1));
  assert.equal(await read(m, 'scheduledTotal'), 100000n * 4n * oys(1));
  await roomInEpoch(m, 4);
  const w = await work(m);
  const [s1, s2, s3] = mine(w, { beneficiary: newAddr() }, 3);
  await submit(m, s1);
  assert.equal((await work(m)).reward, oys(0.5), 'reward shown is limited by the pool');
  const r = await submit(m, s2);
  assert.equal(parseEventLogs({ abi: M.abi, logs: r.logs, eventName: 'Mined' })[0].args.reward, oys(0.5));
  assert.equal(await C.pub.getBalance({ address: m }), 0n);
  assert.equal(await submitError(m, s3), 'PoolEmpty');
  const hash = await S.sendTransaction({ to: m, value: oys(1) });
  const fr = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(parseEventLogs({ abi: M.abi, logs: fr.logs, eventName: 'Funded' })[0].args.amount, oys(1));
  record('reward', true, 'fixed reward, pool limit, PoolEmpty, Funded');
});

test('mining ends after durationEpochs: no reward, MiningEnded, and the rest of the pool can go back without a pause', async () => {
  const m = await deploy({ epochBlocks: 20n, durationEpochs: 2n, initialTarget: TWO256 / 16n }, oys(10));
  assert.equal(await read(m, 'rewardOf', [0n]), oys(1));
  assert.equal(await read(m, 'rewardOf', [1n]), oys(1));
  assert.equal(await read(m, 'rewardOf', [2n]), 0n, 'nothing after the end');
  const end = await read(m, 'endBlock');
  assert.equal(end, (await read(m, 'startBlock')) + 40n);
  await roomInEpoch(m, 3);
  const w = await work(m);
  const [s, late] = mine(w, { beneficiary: newAddr() }, 2);
  await submit(m, s);
  assert.equal(await callError(m, 'withdraw', [X.account.address, 1n], S), 'NotPaused', 'not before the end');
  await tick(Number(end) - (await head()));
  assert.equal(await submitError(m, late), 'MiningEnded');
  assert.equal((await work(m)).reward, 0n, 'work() shows no reward');
  const to = newAddr();
  const left = await C.pub.getBalance({ address: m });
  const wd = await S.writeContract({ address: m, abi: M.abi, functionName: 'withdraw', args: [to, left] });
  await C.pub.waitForTransactionReceipt({ hash: wd });
  assert.equal(await C.pub.getBalance({ address: to }), left, 'rest of the pool returned after the end, no pause needed');
  assert.equal(await callError(m, 'withdraw', [to, 1n], G), 'NotAdmin');
  record('end', true, 'MiningEnded after durationEpochs, rest returned');
});

test('guardian pauses, only the admin unpauses and withdraws (only while paused)', async () => {
  const m = await deploy();
  await roomInEpoch(m, 6);
  const w = await work(m);
  const [s] = mine(w, { beneficiary: newAddr() });
  assert.equal(await callError(m, 'pause', [], X), 'NotGuardian');
  assert.equal(await callError(m, 'withdraw', [X.account.address, 1n], S), 'NotPaused');
  const p = await G.writeContract({ address: m, abi: M.abi, functionName: 'pause' });
  await C.pub.waitForTransactionReceipt({ hash: p });
  assert.equal(await submitError(m, s), 'EnforcedPause');
  assert.equal(await callError(m, 'unpause', [], G), 'NotAdmin');
  assert.equal(await callError(m, 'withdraw', [G.account.address, 1n], G), 'NotAdmin');
  const to = newAddr();
  const wd = await S.writeContract({ address: m, abi: M.abi, functionName: 'withdraw', args: [to, oys(40)] });
  await C.pub.waitForTransactionReceipt({ hash: wd });
  assert.equal(await C.pub.getBalance({ address: to }), oys(40));
  const u = await S.writeContract({ address: m, abi: M.abi, functionName: 'unpause' });
  await C.pub.waitForTransactionReceipt({ hash: u });
  await roomInEpoch(m, 3);
  const [s2] = mine(await work(m), { beneficiary: newAddr() });
  await submit(m, s2);
  assert.equal(await callError(m, 'transferAdmin', [ZERO], S), 'ZeroAddress');
  assert.equal(await callError(m, 'setGuardian', [X.account.address], G), 'NotAdmin');
  record('governance', true, 'pause/unpause/withdraw roles');
});

test('a beneficiary cannot re-enter submit while being paid; a beneficiary that refuses payment fails the solution', async () => {
  const m = await deploy();
  const hash = await S.deployContract({ abi: R.abi, bytecode: R.bytecode, args: [m] });
  const evil = (await C.pub.waitForTransactionReceipt({ hash })).contractAddress;
  await roomInEpoch(m, 6);
  const w = await work(m);
  const [s1, s2] = mine(w, { beneficiary: evil }, 2);
  const arm = await S.writeContract({ address: evil, abi: R.abi, functionName: 'arm', args: [s2.e, s2.nonce] });
  await C.pub.waitForTransactionReceipt({ hash: arm });
  await submit(m, s1);
  assert.equal(await C.pub.readContract({ address: evil, abi: R.abi, functionName: 'reentered' }), false);
  assert.equal(await C.pub.readContract({ address: evil, abi: R.abi, functionName: 'lastError' }), toFunctionSelector('ReentrancyGuardReentrantCall()'));
  assert.equal(await read(m, 'solutionsBy', [evil]), 1n);
  await submit(m, s2);
  assert.equal(await read(m, 'solutionsBy', [evil]), 2n, 'the second solution is fine on its own');

  const h2 = await S.deployContract({ abi: REJ.abi, bytecode: REJ.bytecode });
  const rej = (await C.pub.waitForTransactionReceipt({ hash: h2 })).contractAddress;
  const [s3] = mine(await work(m), { beneficiary: rej });
  assert.equal(await submitError(m, s3), 'PaymentFailed');
  record('reentrancy', true, 'ReentrancyGuardReentrantCall, PaymentFailed');
});

test('replay records of old epochs are deleted, so storage does not grow with every solution', async () => {
  const m = await deploy({ epochBlocks: 20n, targetPerEpoch: 4n, maxPerEpoch: 8n, initialTarget: TWO256 / 16n });
  let maxRecords = 0n;
  for (let round = 0; round < 4; round++) {
    await roomInEpoch(m, 7);
    const w = await work(m);
    for (const s of mine(w, { beneficiary: newAddr() }, 4)) await submit(m, s);
    const n = await read(m, 'replayRecords');
    if (n > maxRecords) maxRecords = n;
    await tick(Number(w.lastBlock) - (await head()) + 1);
  }
  assert.equal(await read(m, 'totalSolutions'), 16n);
  assert.ok(maxRecords <= 10n, `records stay bounded (max ${maxRecords} for 16 solutions)`);
  record('records', true, `max ${maxRecords} records for 16 solutions`);
});

test('rewards follow hash power: a device with 3x the hash rate earns about 3x as much', async () => {
  const m = await deploy({ epochBlocks: 120n, targetPerEpoch: 1000n, maxPerEpoch: 1000n, initialTarget: TWO256 / 512n, maxTarget: TWO256 / 16n, baseReward: oys(0.01) });
  await roomInEpoch(m, 100);
  const w = await work(m);
  const fast = newAddr();
  const slow = newAddr();
  const sf = createSearch({ challenge: w.challenge, beneficiary: fast, feeRecipient: ZERO, feeBps: 0, target: w.target, prefix: hex(24) });
  const ss = createSearch({ challenge: w.challenge, beneficiary: slow, feeRecipient: ZERO, feeBps: 0, target: w.target, prefix: hex(24) });
  // Same time slice for both devices: the fast one does 3x the hashes.
  const found = [];
  for (let slice = 0; slice < 8; slice++) {
    for (const f of sf.run(3 * 1536)) found.push({ e: w.e, beneficiary: fast, feeRecipient: ZERO, feeBps: 0, nonce: BigInt(f.nonce) });
    for (const f of ss.run(1536)) found.push({ e: w.e, beneficiary: slow, feeRecipient: ZERO, feeBps: 0, nonce: BigInt(f.nonce) });
  }
  for (const s of found) await submit(m, s);
  const a = await read(m, 'minedBy', [fast]);
  const b = await read(m, 'minedBy', [slow]);
  const share = Number((a * 1000n) / (a + b)) / 10;
  assert.ok(found.length >= 60, `enough solutions (${found.length})`);
  assert.ok(share > 62 && share < 88, `fast device share ${share}% (expected about 75%)`);
  gas.fairness = { solutions: found.length, fastSharePercent: share };
  record('fairness', true, `3x hash rate earned ${share}% of ${found.length} rewards`);
});

const SHOP = art('OysBioBoosterShop');
const TOKEN = art('MockERC20');
async function deployShop(m, { operator = X.account.address, treasury = newAddr() } = {}) {
  let hash = await S.deployContract({ abi: TOKEN.abi, bytecode: TOKEN.bytecode, args: ['Test USD', 'tUSD', 6] });
  const usd = (await C.pub.waitForTransactionReceipt({ hash })).contractAddress;
  hash = await S.deployContract({ abi: SHOP.abi, bytecode: SHOP.bytecode, args: [m, usd, S.account.address, operator, treasury] });
  const shop = (await C.pub.waitForTransactionReceipt({ hash })).contractAddress;
  const w = async (h) => assert.equal((await C.pub.waitForTransactionReceipt({ hash: h })).status, 'success');
  await w(await S.writeContract({ address: m, abi: M.abi, functionName: 'setBooster', args: [shop] }));
  const USD = (x) => BigInt(Math.round(x * 1e6));
  for (const [price, bps, dur] of [[100, 11000, 200], [1000, 15000, 200], [10000, 25000, 200]]) {
    await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'addTier', args: [USD(price), bps, BigInt(dur)] }));
  }
  return { shop, usd, treasury, USD, w };
}
async function shopError(address, functionName, fargs, wallet) {
  try {
    await C.pub.simulateContract({ address, abi: address === undefined ? M.abi : [...SHOP.abi, ...M.abi.filter((x) => x.type === 'error' || x.name === 'setBoost')], functionName, args: fargs, account: wallet.account });
  } catch (e) {
    for (let x = e; x; x = x.cause) {
      const d = typeof x.data === 'string' ? x.data : x.data && typeof x.data.data === 'string' ? x.data.data : null;
      if (d && d.startsWith('0x') && d.length >= 10) {
        for (const abi of [SHOP.abi, M.abi, TOKEN.abi]) {
          try {
            return decodeErrorResult({ abi, data: d }).errorName;
          } catch {
          }
        }
        return d.slice(0, 10);
      }
      if (x.data && x.data.errorName) return x.data.errorName;
    }
    return 'unknown: ' + (e.shortMessage || e.message);
  }
  return null;
}

test('booster shop: payment goes to the treasury; a booster multiplies only the rewards of its holder; extend, upgrade, no downgrade, grant, pause, expiry', async () => {
  const m = await deploy({ epochBlocks: 60n, targetPerEpoch: 4n, maxPerEpoch: 8n, initialTarget: TWO256 / 16n });
  const { shop, usd, treasury, USD, w } = await deployShop(m);
  const B = S.account.address;
  await w(await S.writeContract({ address: usd, abi: TOKEN.abi, functionName: 'mint', args: [B, USD(20000)] }));
  await w(await S.writeContract({ address: usd, abi: TOKEN.abi, functionName: 'approve', args: [shop, USD(20000)] }));
  const miner = newAddr();
  assert.equal(await callError(m, 'setBoost', [miner, 20000n, 999999n], S), 'NotBooster', 'only the shop sets boosters');
  assert.equal(await shopError(shop, 'buy', [7n, miner], S), 'UnknownTier');

  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'buy', args: [1n, miner] }));
  assert.equal(await C.pub.readContract({ address: usd, abi: TOKEN.abi, functionName: 'balanceOf', args: [treasury] }), USD(1000), 'paid to the treasury');
  assert.equal(await C.pub.readContract({ address: usd, abi: TOKEN.abi, functionName: 'balanceOf', args: [shop] }), 0n, 'the shop holds nothing');
  assert.equal(await read(m, 'boostOf', [miner]), 15000n);
  const [, until1] = await read(m, 'boosts', [miner]);
  assert.equal(await shopError(shop, 'buy', [0n, miner], S), 'WeakerThanActive', 'no downgrade while running');
  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'buy', args: [1n, miner] }));
  assert.equal((await read(m, 'boosts', [miner]))[1], until1 + 200n, 'same tier extends');
  await w(await X.writeContract({ address: shop, abi: SHOP.abi, functionName: 'grant', args: [2n, miner, '0x' + 'ab'.repeat(32)] }));
  assert.equal(await read(m, 'boostOf', [miner]), 25000n, 'operator grant for an off-chain payment upgrades');
  assert.equal(await shopError(shop, 'grant', [2n, miner, '0x' + '00'.repeat(32)], S), 'NotOperator');

  // A boosted solution pays 2.5x and counts 2.5 in the epoch weight; an unboosted one 1x.
  await roomInEpoch(m, 6);
  const wk = await work(m);
  const [sb, b2, b3] = mine(wk, { beneficiary: miner }, 3);
  const other = newAddr();
  const [so] = mine(wk, { beneficiary: other });
  const rb = await submit(m, sb);
  const evb = parseEventLogs({ abi: M.abi, logs: rb.logs, eventName: 'Mined' })[0].args;
  assert.equal(evb.reward, oys(2.5));
  assert.equal(evb.boostBps, 25000n);
  await submit(m, so);
  assert.equal(await C.pub.getBalance({ address: other }), oys(1));
  assert.equal(await read(m, 'epochWeight'), 35000n);
  // Boosters cannot push an epoch past its cap: 35000 + 25000 = 60000 fits, + another 25000 > 80000.
  await submit(m, b2);
  assert.equal(await submitError(m, b3), 'EpochFull');

  // Tier rules and owner-only changes.
  assert.equal(await shopError(shop, 'addTier', [USD(5), 50001, 10n], S), 'BadTier', 'above the mining contract limit');
  assert.equal(await shopError(shop, 'addTier', [USD(5), 10000, 10n], S), 'BadTier', '1x is not a booster');
  assert.equal(await shopError(shop, 'addTier', [USD(5), 12000, 10n], X), 'NotOwner');
  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'setTier', args: [0n, USD(100), 11000, 200n, false] }));
  assert.equal(await shopError(shop, 'buy', [0n, newAddr()], S), 'TierInactive');
  await w(await X.writeContract({ address: shop, abi: SHOP.abi, functionName: 'pause' }));
  assert.equal(await shopError(shop, 'buy', [1n, newAddr()], S), 'EnforcedPause');
  assert.equal(await shopError(shop, 'unpause', [], X), 'NotOwner');

  // The booster ends by itself.
  const end = (await read(m, 'boosts', [miner]))[1];
  await tick(Number(end) - (await head()));
  assert.equal(await read(m, 'boostOf', [miner]), 10000n, 'expired');
  record('booster', true, 'treasury paid, 2.5x reward and weight, cap, extend, no downgrade, grant, pause, expiry');
});

test('boosters shift rewards between miners but do not raise what the pool pays per epoch', async () => {
  const m = await deploy({ epochBlocks: 60n, targetPerEpoch: 10n, maxPerEpoch: 20n, initialTarget: TWO256 / 64n, maxTarget: TWO256 / 16n });
  const { shop, usd, USD, w } = await deployShop(m);
  await w(await S.writeContract({ address: usd, abi: TOKEN.abi, functionName: 'mint', args: [S.account.address, USD(10000)] }));
  await w(await S.writeContract({ address: usd, abi: TOKEN.abi, functionName: 'approve', args: [shop, USD(10000)] }));
  const boosted = newAddr();
  await w(await S.writeContract({ address: shop, abi: SHOP.abi, functionName: 'buy', args: [2n, boosted] }));
  // Epoch A: 10 unboosted solutions = the target weight, so the target stays.
  await roomInEpoch(m, 14);
  let wk = await work(m);
  for (const s of mine(wk, { beneficiary: newAddr() }, 10)) await submit(m, s);
  await tick(Number(wk.lastBlock) - (await head()) + 1);
  const t1 = (await work(m)).target;
  assert.equal(t1, wk.target, 'target weight paid: unchanged');
  // Epoch B: 8 boosted solutions = 20 solutions of weight, twice the target: harder for everyone.
  await roomInEpoch(m, 14);
  wk = await work(m);
  let paid = 0n;
  for (const s of mine(wk, { beneficiary: boosted }, 8)) {
    if ((await submitError(m, s)) === 'EpochFull') break;
    await submit(m, s);
    paid += oys(2.5);
  }
  assert.ok(paid <= 20n * oys(1), 'the epoch never pays more than maxPerEpoch unboosted rewards');
  await tick(Number(wk.lastBlock) - (await head()) + 1);
  const t2 = (await work(m)).target;
  assert.ok(t2 < wk.target, 'boosted weight above the target makes solutions harder for everyone');
  record('booster-weight', true, 'boosted weight raises difficulty; payout per epoch capped');
});

test('free mining stops at the daily cap per address; another address or a booster mines on', async () => {
  assert.equal(await deployError({ freeDailyCap: oys(0.5) }), 'BadConfig', 'a cap below one reward is refused');
  const m = await deploy({ epochBlocks: 60n, targetPerEpoch: 8n, maxPerEpoch: 16n, initialTarget: TWO256 / 16n, freeDailyCap: oys(2) }, oys(100));
  const { shop, w } = await deployShop(m);
  await roomInEpoch(m, 20);
  const wk = await work(m);
  const B = newAddr();
  const [s1, s2, s3] = mine(wk, { beneficiary: B }, 3);
  await submit(m, s1, X);
  await submit(m, s2, X);
  assert.equal(await C.pub.getBalance({ address: B }), oys(2));
  assert.equal(await read(m, 'freeLeftToday', [B]), 0n);
  assert.equal(await submitError(m, s3, X), 'DailyLimit', 'the third free solution of the day is refused');
  const D = newAddr();
  const [d1] = mine(wk, { beneficiary: D });
  await submit(m, d1, X);
  assert.equal(await C.pub.getBalance({ address: D }), oys(1), 'the cap is per address');
  await w(await X.writeContract({ address: shop, abi: SHOP.abi, functionName: 'grant', args: [0n, B, '0x' + 'cd'.repeat(32)] }));
  assert.equal(await read(m, 'freeLeftToday', [B]), 2n ** 256n - 1n, 'no daily limit with a booster');
  await submit(m, s3, X);
  assert.equal(await C.pub.getBalance({ address: B }), oys(3.1), 'a booster mines past the free cap, times 1.1');
  record('free cap', true, '2 a day per address free, unlimited with a booster');
});
