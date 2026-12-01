// OysBioHolderStaking on a real OysBio node: flexible and locked plans (7% / 10% in production; here a
// flexible plan and an 8-second lock), rewards to the wei from block times, the pool kept apart from the
// stakes, owed rewards paid after funding, rate changes for new positions only, cap, pause, end of the
// program, admin withdrawals limited to the free pool, slot reuse, roles and reentrancy.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeDeployData } from 'viem';
import { startChain, oys } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(HERE, '..', 'artifacts');
const RESULTS = path.resolve(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const H = art('OysBioHolderStaking');
const R = art('HolderStakingReentrant');
const YEAR = 365n * 86400n;
const ZERO = '0x0000000000000000000000000000000000000000';
const results = [];
let C, A, G, U1, U2, U3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const record = (id, note) => results.push({ id, ok: true, note });

function errorName(e) {
  for (let x = e; x; x = x.cause) {
    const d = typeof x.data === 'string' ? x.data : x.data && typeof x.data.data === 'string' ? x.data.data : null;
    if (d && d.startsWith('0x') && d.length >= 10) {
      try { return decodeErrorResult({ abi: H.abi, data: d }).errorName; } catch { return d.slice(0, 10); }
    }
    if (x.data && x.data.errorName) return x.data.errorName;
  }
  return 'unknown: ' + (e.shortMessage || e.message);
}
const PLANS = { locks: [0n, 8n], aprs: [700, 1000] };
async function deploy(o = {}) {
  const c = { min: oys(100), cap: oys(1_000_000), ...PLANS, ...o };
  const hash = await A.deployContract({ abi: H.abi, bytecode: H.bytecode, args: [A.account.address, G.account.address, c.min, c.cap, c.locks, c.aprs] });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return r.contractAddress;
}
async function deployError(args) {
  try { await C.pub.call({ account: A.account, data: encodeDeployData({ abi: H.abi, bytecode: H.bytecode, args }) }); } catch (e) { return errorName(e); }
  return null;
}
const read = (a, fn, args = []) => C.pub.readContract({ address: a, abi: H.abi, functionName: fn, args });
async function send(w, a, fn, args = [], value = 0n) {
  const hash = await w.writeContract({ address: a, abi: H.abi, functionName: fn, args, value, gas: 600_000n });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', fn);
  return r;
}
async function fails(w, a, fn, args = [], value = 0n) {
  try { await C.pub.simulateContract({ address: a, abi: H.abi, functionName: fn, args, value, account: w.account }); } catch (e) { return errorName(e); }
  return null;
}
const ts = async (r) => (await C.pub.getBlock({ blockNumber: r.blockNumber })).timestamp;
const reward = (amount, bps, dt) => (amount * BigInt(bps) * dt) / (10_000n * YEAR);
async function fund(a, v) { const h = await A.sendTransaction({ to: a, value: v }); await C.pub.waitForTransactionReceipt({ hash: h }); }
async function tick() { const h = await A.sendTransaction({ to: A.account.address, value: 0n }); await C.pub.waitForTransactionReceipt({ hash: h }); }
const covered = async (a) => (await C.pub.getBalance({ address: a })) >= (await read(a, 'totalStaked'));

before(async () => {
  C = await startChain({ port: 32811, accounts: 6 });
  [A, G, U1, U2, U3] = C.wallets;
  await tick();
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'holder-staking.json'), JSON.stringify({ date: new Date().toISOString(), passed: results.length, results }, null, 2) + '\n');
  if (C) await C.stop();
});

test('constructor refuses zero roles, bad limits and bad plans', async () => {
  const base = [A.account.address, G.account.address, oys(100), oys(1000), [0n, 8n], [700, 1000]];
  const w = (i, v) => base.map((x, j) => (j === i ? v : x));
  assert.equal(await deployError(w(0, ZERO)), 'ZeroAddress');
  assert.equal(await deployError(w(1, ZERO)), 'ZeroAddress');
  assert.equal(await deployError(w(2, 0n)), 'BadConfig');
  assert.equal(await deployError(w(3, oys(99))), 'BadConfig', 'cap below the minimum');
  assert.equal(await deployError(w(4, [])), 'BadConfig');
  assert.equal(await deployError(w(5, [700])), 'BadConfig', 'lengths differ');
  assert.equal(await deployError(w(5, [700, 3001])), 'BadConfig', 'rate above 30%');
  assert.equal(await deployError(w(4, [0n, 6n * YEAR])), 'BadConfig', 'lock above 5 years');
  assert.equal(await deployError(base), null);
  record('constructor', '8 refusals');
});

test('flexible plan: stake, rewards to the wei, unstake any time with the rewards', async () => {
  const s = await deploy();
  await fund(s, oys(10_000));
  const r1 = await send(U1, s, 'stake', [0n], oys(1000));
  const [list] = await read(s, 'positionsOf', [U1.account.address]);
  assert.equal(list[0].aprBps, 700);
  assert.equal(list[0].lockUntil, await ts(r1), 'flexible: no lock');
  await sleep(3000);
  const before = await C.pub.getBalance({ address: U1.account.address });
  const r2 = await send(U1, s, 'claim', [0n]);
  const want = reward(oys(1000), 700, (await ts(r2)) - (await ts(r1)));
  const paid = (await C.pub.getBalance({ address: U1.account.address })) - before + r2.gasUsed * r2.effectiveGasPrice;
  assert.equal(paid, want, '7% a year, per second');
  await sleep(2000);
  const b2 = await C.pub.getBalance({ address: U1.account.address });
  const r3 = await send(U1, s, 'unstake', [0n]);
  const got = (await C.pub.getBalance({ address: U1.account.address })) - b2 + r3.gasUsed * r3.effectiveGasPrice;
  assert.equal(got, oys(1000) + reward(oys(1000), 700, (await ts(r3)) - (await ts(r2))), 'stake back plus rewards');
  assert.equal(await read(s, 'totalStaked'), 0n);
  assert.equal(await fails(U1, s, 'unstake', [0n]), 'AlreadyUnstaked');
  record('flexible', `paid ${want} wei in ${(await ts(r2)) - (await ts(r1))} s`);
});

test('locked plan: 10%, no unstake before the lock ends, full term paid', async () => {
  const s = await deploy();
  await fund(s, oys(10_000));
  const r1 = await send(U2, s, 'stake', [1n], oys(5000));
  assert.equal(await fails(U2, s, 'unstake', [0n]), 'Locked');
  await sleep(9000);
  await tick();
  const b = await C.pub.getBalance({ address: U2.account.address });
  const r2 = await send(U2, s, 'unstake', [0n]);
  const got = (await C.pub.getBalance({ address: U2.account.address })) - b + r2.gasUsed * r2.effectiveGasPrice;
  assert.equal(got, oys(5000) + reward(oys(5000), 1000, (await ts(r2)) - (await ts(r1))));
  record('locked', 'refused before the lock, paid after');
});

test('a stake never pays a reward: empty pool keeps rewards owed, funding pays them later', async () => {
  const s = await deploy();
  const r1 = await send(U1, s, 'stake', [0n], oys(1000));
  await send(U2, s, 'stake', [0n], oys(2000));
  await sleep(2000);
  const b = await C.pub.getBalance({ address: U1.account.address });
  const r2 = await send(U1, s, 'unstake', [0n]);
  const got = (await C.pub.getBalance({ address: U1.account.address })) - b + r2.gasUsed * r2.effectiveGasPrice;
  assert.equal(got, oys(1000), 'only the stake comes back while the pool is empty');
  const [list, pending] = await read(s, 'positionsOf', [U1.account.address]);
  const owed = reward(oys(1000), 700, (await ts(r2)) - (await ts(r1)));
  assert.equal(list[0].owed, owed);
  assert.equal(pending[0], owed);
  assert.equal(await read(s, 'totalOwed'), owed);
  assert.ok(await covered(s), 'the other stake is fully covered');
  assert.equal(await C.pub.getBalance({ address: s }), oys(2000));
  await fund(s, oys(100));
  const b2 = await C.pub.getBalance({ address: U1.account.address });
  const r3 = await send(U1, s, 'claim', [0n]);
  assert.equal((await C.pub.getBalance({ address: U1.account.address })) - b2 + r3.gasUsed * r3.effectiveGasPrice, owed, 'owed rewards paid after funding');
  assert.equal(await read(s, 'totalOwed'), 0n);
  record('pool apart', `owed ${owed} wei paid after funding`);
});

test('rate change applies only to new positions; cap, minimum, closed plan, pause', async () => {
  const s = await deploy({ cap: oys(3000) });
  await fund(s, oys(1000));
  await send(U1, s, 'stake', [0n], oys(1000));
  await send(A, s, 'setPlan', [0n, 500, true]);
  await send(U2, s, 'stake', [0n], oys(1000));
  const [l1] = await read(s, 'positionsOf', [U1.account.address]);
  const [l2] = await read(s, 'positionsOf', [U2.account.address]);
  assert.equal(l1[0].aprBps, 700, 'the old position keeps 7%');
  assert.equal(l2[0].aprBps, 500);
  assert.equal(await fails(U3, s, 'stake', [0n], oys(99)), 'StakeTooLow');
  assert.equal(await fails(U3, s, 'stake', [0n], oys(1001)), 'CapReached');
  await send(A, s, 'setPlan', [1n, 1000, false]);
  assert.equal(await fails(U3, s, 'stake', [1n], oys(100)), 'PlanClosed');
  assert.equal(await fails(U3, s, 'stake', [5n], oys(100)), 'PlanClosed');
  await send(G, s, 'pause');
  assert.equal(await fails(U3, s, 'stake', [0n], oys(100)), 'EnforcedPause');
  await send(U1, s, 'claim', [0n]);
  await send(U1, s, 'unstake', [0n]);
  assert.equal(await fails(G, s, 'unpause'), 'NotAdmin');
  await send(A, s, 'unpause');
  await send(U3, s, 'stake', [0n], oys(100));
  assert.equal(await read(s, 'maxYearlyRewards'), (oys(3000) * 500n) / 10_000n, 'cap x highest open rate');
  record('limits', 'rate, cap, minimum, closed plan, pause');
});

test('end of the program: 30 days notice, never before a lock ends; admin withdraws only the free pool', async () => {
  const s = await deploy({ locks: [0n, 40n * 86400n] });
  await fund(s, oys(500));
  await send(U1, s, 'stake', [1n], oys(1000));
  const now = (await C.pub.getBlock()).timestamp;
  assert.equal(await fails(A, s, 'setRewardsEnd', [now + 10n * 86400n]), 'BadConfig', 'less than 30 days notice');
  assert.equal(await fails(A, s, 'setRewardsEnd', [now + 35n * 86400n]), 'BadConfig', 'before the 40-day lock ends');
  const end = await read(s, 'maxLockUntil');
  await send(A, s, 'setRewardsEnd', [end]);
  assert.equal(await read(s, 'rewardsEnd'), end, 'the end may be exactly when the last lock ends');
  await sleep(1500);
  await tick();
  assert.equal(await fails(U2, s, 'stake', [1n], oys(100)), 'LockPastRewardsEnd');
  assert.equal(await fails(U1, s, 'setRewardsEnd', [0n]), 'NotAdmin');
  await sleep(2000);
  await send(U1, s, 'claim', [0n]);
  await send(A, s, 'setPlan', [0n, 0, true]);
  const pool = await read(s, 'rewardPool');
  const owedNow = await read(s, 'totalOwed');
  assert.equal(await fails(A, s, 'withdrawRewardPool', [A.account.address, pool - owedNow + 1n]), 'NotEnoughPool');
  await send(A, s, 'withdrawRewardPool', [A.account.address, pool - owedNow]);
  assert.ok(await covered(s));
  assert.equal(await fails(U1, s, 'withdrawRewardPool', [U1.account.address, 1n]), 'NotAdmin');
  record('end and withdraw', 'notice, lock end, free pool only');
});

test('slots are reused after unstake; at most 20 open positions per account', async () => {
  const s = await deploy({ min: oys(1) });
  await fund(s, oys(100));
  for (let i = 0; i < 20; i++) await send(U3, s, 'stake', [0n], oys(1));
  assert.equal(await fails(U3, s, 'stake', [0n], oys(1)), 'TooManyPositions');
  await send(U3, s, 'unstake', [4n]);
  const r = await send(U3, s, 'stake', [0n], oys(2));
  const [list] = await read(s, 'positionsOf', [U3.account.address]);
  assert.equal(list.length, 20);
  assert.equal(list[4].amount, oys(2), 'the closed slot was reused');
  assert.ok(r);
  record('slots', '20 positions, reuse');
});

test('a staker contract cannot re-enter unstake or claim while being paid', async () => {
  const s = await deploy();
  await fund(s, oys(1000));
  const h = await A.deployContract({ abi: R.abi, bytecode: R.bytecode, args: [s] });
  const m = (await C.pub.waitForTransactionReceipt({ hash: h })).contractAddress;
  const call = async (fn, args = [], value = 0n) => { const x = await A.writeContract({ address: m, abi: R.abi, functionName: fn, args, value, gas: 900_000n }); return C.pub.waitForTransactionReceipt({ hash: x }); };
  await call('stake', [0n], oys(100));
  await sleep(1500);
  const r = await call('unstake', [0n]);
  assert.equal(r.status, 'success');
  assert.equal(await C.pub.readContract({ address: m, abi: R.abi, functionName: 'reentered' }), false);
  assert.equal(await read(s, 'totalStaked'), 0n);
  assert.ok(await covered(s));
  record('reentrancy', 'refused');
});

test('mainnet launch flow: the deployer pauses and hands admin to the timelock; no stake until the timelock unpauses', async () => {
  const s = await deploy(); // A = deployer as temporary admin, G = guardian
  const T = U3; // stands in for the Holder staking rewards timelock
  await send(A, s, 'pause');
  await send(A, s, 'transferAdmin', [T.account.address]);
  assert.equal((await read(s, 'admin')).toLowerCase(), T.account.address.toLowerCase());
  assert.equal(await read(s, 'paused'), true);
  assert.equal(await fails(U1, s, 'stake', [0n], oys(100)), 'EnforcedPause');
  assert.equal(await fails(A, s, 'unpause'), 'NotAdmin', 'the deployer keeps no role');
  assert.equal(await fails(A, s, 'transferAdmin', [A.account.address]), 'NotAdmin');
  assert.equal(await fails(G, s, 'unpause'), 'NotAdmin', 'the guardian can pause but never open');
  await fund(s, oys(1000));
  await send(T, s, 'unpause');
  await send(U1, s, 'stake', [0n], oys(100));
  assert.equal(await read(s, 'totalStaked'), oys(100));
  record('launch flow', 'paused, admin to timelock, deployer and guardian cannot open, timelock opens');
});
