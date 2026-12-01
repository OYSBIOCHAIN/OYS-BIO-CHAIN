// OysBioValidatorStaking on a real OysBio node: registration and bond, company approval, slots, APR
// accrual to the second (from block timestamps), the reward pool kept apart from the stakes, jail,
// exit with unbonding, slashing to the treasury, APR changes, roles and reentrancy.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeDeployData, parseEventLogs, toFunctionSelector } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(HERE, '..', 'artifacts');
const RESULTS = path.resolve(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const K = art('OysBioValidatorStaking');
const R = art('StakingReentrant');
const YEAR = 365n * 86400n;
const ZERO = '0x0000000000000000000000000000000000000000';
const results = [];
const gas = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let C;
let A; // admin (stands in for the timelock)
let REG; // registrar (the company)
let G; // guardian
let V1; // operator 1
let V2; // operator 2
let V3; // operator 3
let TREASURY;

const newAddr = () => privateKeyToAccount(generatePrivateKey()).address;
const status = ['None', 'Pending', 'Active', 'Jailed', 'Exiting', 'Rejected', 'Withdrawn'];
function errorName(e) {
  for (let x = e; x; x = x.cause) {
    const d = typeof x.data === 'string' ? x.data : x.data && typeof x.data.data === 'string' ? x.data.data : null;
    if (d && d.startsWith('0x') && d.length >= 10) {
      try {
        return decodeErrorResult({ abi: K.abi, data: d }).errorName;
      } catch {
        return d.slice(0, 10);
      }
    }
    if (x.data && x.data.errorName) return x.data.errorName;
  }
  return 'unknown: ' + (e.shortMessage || e.message);
}
// Lock terms for the tests: 4, 8 and 30 seconds at 15%, 17% and 20% (the testnet uses 6 months, 1 year, 3 years).
const CFG = { minStake: oys(1000), maxValidators: 2n, unbonding: 6n, durations: [4n, 8n, 30n], aprs: [1500n, 1700n, 2000n] };
async function deploy(cfg = {}, value = 0n) {
  const c = { ...CFG, ...cfg };
  const hash = await A.deployContract({ abi: K.abi, bytecode: K.bytecode, args: [A.account.address, REG.account.address, G.account.address, TREASURY, c.minStake, c.maxValidators, c.unbonding, c.rewardCap ?? c.minStake * 2n, c.durations, c.aprs], value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success');
  return r.contractAddress;
}
async function deployError(args) {
  try {
    await C.pub.call({ account: A.account, data: encodeDeployData({ abi: K.abi, bytecode: K.bytecode, args }) });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
const read = (address, functionName, args = []) => C.pub.readContract({ address, abi: K.abi, functionName, args });
async function send(wallet, address, functionName, args = [], value = 0n) {
  const hash = await wallet.writeContract({ address, abi: K.abi, functionName, args, value, gas: 600_000n });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', functionName);
  return r;
}
async function fails(wallet, address, functionName, args = [], value = 0n) {
  try {
    await C.pub.simulateContract({ address, abi: K.abi, functionName, args, value, account: wallet.account });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
const blockTime = async (r) => (await C.pub.getBlock({ blockNumber: r.blockNumber })).timestamp;
const stateOf = async (address, op) => {
  const [v, pending] = await read(address, 'validator', [op]);
  return { ...v, statusName: status[v.status], pending };
};
const record = (id, note) => results.push({ id, ok: true, note });
// The dev chain makes a block only for a transaction; views and simulations see the time of the last block.
async function tick() {
  const hash = await A.sendTransaction({ to: A.account.address, value: 0n });
  await C.pub.waitForTransactionReceipt({ hash });
}

before(async () => {
  C = await startChain({ port: 32799, accounts: 7 });
  [A, REG, G, V1, V2, V3] = C.wallets;
  TREASURY = newAddr();
  const hash = await A.sendTransaction({ to: A.account.address, value: 0n });
  await C.pub.waitForTransactionReceipt({ hash });
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'staking.json'), JSON.stringify({ date: new Date().toISOString(), passed: results.length, gas, results }, null, 2) + '\n');
  if (C) await C.stop();
});

test('constructor refuses zero roles and unsafe settings, including bad lock terms', async () => {
  const base = [A.account.address, REG.account.address, G.account.address, TREASURY, oys(1000), 2n, 6n, oys(1000), [4n, 8n, 30n], [1500n, 1700n, 2000n]];
  const w = (i, v) => base.map((x, j) => (j === i ? v : x));
  assert.equal(await deployError(w(0, ZERO)), 'ZeroAddress');
  assert.equal(await deployError(w(1, ZERO)), 'ZeroAddress');
  assert.equal(await deployError(w(3, ZERO)), 'ZeroAddress');
  assert.equal(await deployError(w(4, 0n)), 'BadConfig');
  assert.equal(await deployError(w(5, 0n)), 'BadConfig');
  assert.equal(await deployError(w(5, 51n)), 'BadConfig');
  assert.equal(await deployError(w(6, 0n)), 'BadConfig');
  assert.equal(await deployError(w(6, 366n * 86400n)), 'BadConfig');
  assert.equal(await deployError(w(7, oys(999))), 'BadConfig', 'reward cap below the minimum stake');
  assert.equal(await deployError(w(8, [])), 'BadConfig', 'no terms');
  assert.equal(await deployError(w(9, [1500n, 1700n])), 'BadConfig', 'lengths differ');
  assert.equal(await deployError(w(8, [8n, 4n, 30n])), 'BadConfig', 'terms must grow');
  assert.equal(await deployError(w(8, [0n, 8n, 30n])), 'BadConfig');
  assert.equal(await deployError(w(9, [1500n, 1700n, 5001n])), 'AprTooHigh');
  assert.equal(await deployError(base), null);
  record('constructor', '14 refusals');
});

test('registration: minimum bond, name, one registration per operator, one operator per signing key, queue limit, pause', async () => {
  const s = await deploy();
  const signer = newAddr();
  assert.equal(await fails(V1, s, 'register', [signer, 'Clinic A', 0n], oys(999)), 'StakeTooLow');
  assert.equal(await fails(V1, s, 'register', [signer, '', 0n], oys(1000)), 'BadName');
  assert.equal(await fails(V1, s, 'register', [signer, 'x'.repeat(65), 0n], oys(1000)), 'BadName');
  assert.equal(await fails(V1, s, 'register', [ZERO, 'Clinic A', 0n], oys(1000)), 'ZeroAddress');
  const r = await send(V1, s, 'register', [signer, 'Clinic A', 0n], oys(1000));
  gas.register = Number(r.gasUsed);
  const ev = parseEventLogs({ abi: K.abi, logs: r.logs, eventName: 'Registered' })[0].args;
  assert.equal(ev.signer, signer);
  assert.equal(ev.stake, oys(1000));
  const v = await stateOf(s, V1.account.address);
  assert.equal(v.statusName, 'Pending');
  assert.equal(v.stake, oys(1000));
  assert.equal(await read(s, 'operatorOfSigner', [signer]), V1.account.address);
  assert.equal(await read(s, 'totalLocked'), oys(1000));
  assert.equal(await fails(V1, s, 'register', [newAddr(), 'again', 0n], oys(1000)), 'AlreadyRegistered');
  assert.equal(await fails(V2, s, 'register', [signer, 'Clinic B', 0n], oys(1000)), 'SignerTaken');
  await send(V2, s, 'register', [newAddr(), 'Clinic B', 0n], oys(1000));
  assert.equal(await fails(V3, s, 'register', [newAddr(), 'Clinic C', 0n], oys(1000)), 'QueueFull', 'at most maxValidators candidates waiting');
  await send(G, s, 'pause');
  assert.equal(await fails(V3, s, 'addStake', [], oys(1)), 'EnforcedPause');
  assert.equal(await fails(G, s, 'unpause'), 'NotAdmin');
  await send(A, s, 'unpause');
  record('register', 'bond, name, duplicates, signer, queue, pause');
});

test('only the registrar activates; slots are limited; rewards accrue at the APR to the second from block time', async () => {
  const s = await deploy({ maxValidators: 1n }, oys(100));
  await send(V1, s, 'register', [newAddr(), 'Clinic A', 2n], oys(1000));
  assert.equal(await fails(V1, s, 'activate', [V1.account.address]), 'NotRegistrar');
  const ra = await send(REG, s, 'activate', [V1.account.address]);
  gas.activate = Number(ra.gasUsed);
  const t0 = await blockTime(ra);
  assert.equal((await stateOf(s, V1.account.address)).statusName, 'Active');
  await send(V2, s, 'register', [newAddr(), 'Clinic B', 0n], oys(1000));
  assert.equal(await fails(REG, s, 'activate', [V2.account.address]), 'NoSlot');
  await sleep(4000);
  const before = await C.pub.getBalance({ address: V1.account.address });
  const rc = await send(V1, s, 'claim');
  gas.claim = Number(rc.gasUsed);
  const t1 = await blockTime(rc);
  const expected = (oys(1000) * 2000n * (t1 - t0)) / (10000n * YEAR);
  const ev = parseEventLogs({ abi: K.abi, logs: rc.logs, eventName: 'RewardsClaimed' })[0].args;
  assert.equal(ev.amount, expected, `20% APR for ${t1 - t0} s`);
  assert.ok(expected > 0n);
  const fee = rc.gasUsed * rc.effectiveGasPrice;
  assert.equal(await C.pub.getBalance({ address: V1.account.address }), before + expected - fee);
  const [owedNow, perYear] = await read(s, 'obligations');
  assert.equal(perYear, oys(200), '20% of 1,000');
  assert.ok(owedNow < oys(1));
  record('accrual', `${t1 - t0} s at 20% = ${expected} wei, exact`);
});

test('the reward pool is separate from the stakes: an empty pool pays nothing and keeps the rest owed; the pool can never be drawn from stakes', async () => {
  const s = await deploy({}, 0n);
  await send(V1, s, 'register', [newAddr(), 'Clinic A', 0n], oys(1000));
  await send(REG, s, 'activate', [V1.account.address]);
  await sleep(3000);
  await tick();
  assert.equal(await read(s, 'rewardPool'), 0n);
  assert.equal(await fails(V1, s, 'claim'), 'AmountTooHigh', 'empty pool: nothing paid, stake untouched');
  const tiny = 10n ** 12n;
  const hash = await A.sendTransaction({ to: s, value: tiny });
  const fr = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(parseEventLogs({ abi: K.abi, logs: fr.logs, eventName: 'RewardsFunded' })[0].args.amount, tiny);
  await sleep(1500);
  const rc = await send(V1, s, 'claim');
  const ev = parseEventLogs({ abi: K.abi, logs: rc.logs, eventName: 'RewardsClaimed' })[0].args;
  assert.equal(ev.amount, tiny, 'paid what the pool held');
  assert.ok(ev.stillOwed > 0n, 'the rest stays owed');
  assert.equal(await read(s, 'totalLocked'), oys(1000));
  assert.equal(await C.pub.getBalance({ address: s }), oys(1000), 'the stake is still all there');
  assert.equal(await fails(A, s, 'withdrawRewardPool', [A.account.address, 1n]), 'AmountTooHigh', 'admin cannot take stakes');
  assert.equal(await fails(V2, s, 'withdrawRewardPool', [V2.account.address, 0n]), 'NotAdmin');
  record('pool', 'stakes never pay rewards; owed kept');
});

test('jail stops rewards, unjail resumes; guardian can jail; only the registrar unjails', async () => {
  const s = await deploy({}, oys(100));
  await send(V1, s, 'register', [newAddr(), 'Clinic A', 0n], oys(1000));
  await send(REG, s, 'activate', [V1.account.address]);
  await sleep(2000);
  assert.equal(await fails(V2, s, 'jail', [V1.account.address, 'x']), 'NotGuardian');
  const rj = await send(G, s, 'jail', [V1.account.address, 'offline for 2 hours']);
  const owedAtJail = (await stateOf(s, V1.account.address)).owed;
  await sleep(3000);
  await tick();
  const v = await stateOf(s, V1.account.address);
  assert.equal(v.statusName, 'Jailed');
  assert.equal(v.pending, owedAtJail, 'no rewards while jailed');
  assert.equal(await fails(G, s, 'unjail', [V1.account.address]), 'NotRegistrar');
  const ru = await send(REG, s, 'unjail', [V1.account.address]);
  assert.ok((await blockTime(ru)) > (await blockTime(rj)));
  await sleep(2000);
  await tick();
  assert.ok((await stateOf(s, V1.account.address)).pending > owedAtJail, 'rewards again after unjail');
  record('jail', 'no accrual while jailed');
});

test('exit: rewards stop, the stake unlocks after the unbonding period; a rejected candidate withdraws at once', async () => {
  const s = await deploy({ unbonding: 6n }, oys(100));
  await send(V1, s, 'register', [newAddr(), 'Clinic A', 0n], oys(1000));
  const rAct = await send(REG, s, 'activate', [V1.account.address]);
  assert.equal((await stateOf(s, V1.account.address)).lockUntil, (await blockTime(rAct)) + 4n, 'locked for the 4-second term');
  assert.equal(await fails(V1, s, 'requestExit'), 'StillLocked', 'cannot leave before the term ends');
  await sleep(4500);
  await tick();
  const rx = await send(V1, s, 'requestExit');
  const tx = await blockTime(rx);
  const v = await stateOf(s, V1.account.address);
  assert.equal(v.statusName, 'Exiting');
  assert.equal(v.unlockAt, tx + 6n);
  assert.equal(await read(s, 'activeCount'), 0n, 'slot freed');
  assert.equal(await fails(V1, s, 'withdraw'), 'StillLocked');
  const pendingAtExit = v.pending;
  await sleep(7000);
  assert.equal((await stateOf(s, V1.account.address)).pending, pendingAtExit, 'no rewards while exiting');
  const before = await C.pub.getBalance({ address: V1.account.address });
  const rw = await send(V1, s, 'withdraw');
  gas.withdraw = Number(rw.gasUsed);
  assert.equal(await C.pub.getBalance({ address: V1.account.address }), before + oys(1000) - rw.gasUsed * rw.effectiveGasPrice);
  assert.equal((await stateOf(s, V1.account.address)).statusName, 'Withdrawn');
  assert.equal(await read(s, 'totalLocked'), 0n);
  await send(V1, s, 'claim');
  assert.equal((await stateOf(s, V1.account.address)).owed, 0n, 'rewards earned before the exit can still be claimed');

  await send(V2, s, 'register', [newAddr(), 'Clinic B', 0n], oys(1000));
  await send(REG, s, 'reject', [V2.account.address, 'identity check failed']);
  await send(V2, s, 'withdraw');
  assert.equal((await stateOf(s, V2.account.address)).statusName, 'Withdrawn');
  const sig = newAddr();
  await send(V2, s, 'register', [sig, 'Clinic B again', 0n], oys(1000));
  assert.equal((await stateOf(s, V2.account.address)).statusName, 'Pending', 'can register again after withdrawing');
  record('exit', 'unbonding, withdraw, reject, re-register');
});

test('slash: only the admin, to the treasury; a validator below the minimum is jailed; APR changes keep earned rewards', async () => {
  const s = await deploy({}, oys(100));
  await send(V1, s, 'register', [newAddr(), 'Clinic A', 0n], oys(1500));
  await send(REG, s, 'activate', [V1.account.address]);
  assert.equal(await fails(REG, s, 'slash', [V1.account.address, oys(1), 'x']), 'NotAdmin');
  assert.equal(await fails(A, s, 'slash', [V1.account.address, oys(1501), 'x']), 'AmountTooHigh');
  const r = await send(A, s, 'slash', [V1.account.address, oys(600), 'double signing at block 123']);
  assert.equal(await C.pub.getBalance({ address: TREASURY }), oys(600));
  const v = await stateOf(s, V1.account.address);
  assert.equal(v.stake, oys(900));
  assert.equal(v.slashed, oys(600));
  assert.equal(v.statusName, 'Jailed', 'below the 1,000 minimum');
  assert.equal(await read(s, 'totalLocked'), oys(900));
  assert.ok(parseEventLogs({ abi: K.abi, logs: r.logs, eventName: 'Slashed' }).length === 1);
  assert.equal(await fails(REG, s, 'unjail', [V1.account.address]), 'StakeTooLow');
  await send(V1, s, 'addStake', [], oys(200));
  await send(REG, s, 'unjail', [V1.account.address]);
  await sleep(2000);
  const owedBefore = (await stateOf(s, V1.account.address)).pending;
  assert.equal(await fails(A, s, 'setTermApr', [0n, 5001n]), 'AprTooHigh');
  assert.equal(await fails(A, s, 'setTermApr', [3n, 1000n]), 'BadTerm');
  assert.equal(await fails(REG, s, 'setTermApr', [0n, 1000n]), 'NotAdmin');
  await send(A, s, 'setTermApr', [0n, 0n]);
  const settled = (await stateOf(s, V1.account.address)).owed;
  assert.ok(settled >= owedBefore, 'rewards earned at the old APR are kept');
  await sleep(2000);
  assert.equal((await stateOf(s, V1.account.address)).pending, settled, 'nothing at 0%');
  record('slash', 'treasury, jail below minimum, APR change settles');
});

test('an operator contract cannot re-enter withdraw or claim while being paid', async () => {
  const s = await deploy({ unbonding: 3n }, oys(100));
  const hash = await V1.deployContract({ abi: R.abi, bytecode: R.bytecode, args: [s] });
  const evil = (await C.pub.waitForTransactionReceipt({ hash })).contractAddress;
  const w = async (fn, args = [], value = 0n) => {
    const h = await V1.writeContract({ address: evil, abi: R.abi, functionName: fn, args, value, gas: 800_000n });
    const r = await C.pub.waitForTransactionReceipt({ hash: h });
    assert.equal(r.status, 'success', fn);
  };
  await w('register', [newAddr()], oys(1000));
  await send(REG, s, 'activate', [evil]);
  await sleep(2000);
  await w('claimWith', [2]);
  assert.equal(await C.pub.readContract({ address: evil, abi: R.abi, functionName: 'reentered' }), false);
  assert.equal(await C.pub.readContract({ address: evil, abi: R.abi, functionName: 'lastError' }), toFunctionSelector('ReentrancyGuardReentrantCall()'));
  await sleep(4500);
  await tick();
  await w('exit');
  await sleep(4000);
  await w('withdrawWith', [1]);
  assert.equal(await C.pub.readContract({ address: evil, abi: R.abi, functionName: 'reentered' }), false);
  assert.equal(await read(s, 'totalLocked'), 0n);
  assert.ok((await C.pub.getBalance({ address: evil })) >= oys(1000), 'paid once');
  record('reentrancy', 'ReentrancyGuardReentrantCall on claim and withdraw');
});

test('lock terms: each term earns its own rate (15%, 17%, 20%), a relock moves to a longer term and its rate, never to a shorter lock', async () => {
  const s = await deploy({ maxValidators: 3n }, oys(1000));
  const ops = [V1, V2, V3];
  const acts = [];
  for (let t = 0; t < 3; t++) {
    await send(ops[t], s, 'register', [newAddr(), 'Clinic ' + t, BigInt(t)], oys(1000));
    acts.push(await send(REG, s, 'activate', [ops[t].account.address]));
  }
  const [durations, aprs] = await read(s, 'terms');
  assert.deepEqual(aprs, [1500n, 1700n, 2000n]);
  assert.deepEqual(durations, [4n, 8n, 30n]);
  assert.equal(await fails(V1, s, 'register', [newAddr(), 'x', 3n], oys(1000)), 'BadTerm', 'only terms 0, 1 and 2 exist');
  await sleep(3000);
  const claims = [];
  for (let t = 0; t < 3; t++) {
    const r = await send(ops[t], s, 'claim');
    const paid = parseEventLogs({ abi: K.abi, logs: r.logs, eventName: 'RewardsClaimed' })[0].args.amount;
    const dt = (await blockTime(r)) - (await blockTime(acts[t]));
    assert.equal(paid, (oys(1000) * aprs[t] * dt) / (10000n * YEAR), `term ${t}: ${aprs[t]} bps for ${dt} s`);
    assert.equal(await read(s, 'aprOf', [ops[t].account.address]), aprs[t]);
    claims.push(paid);
  }
  const [, perYear] = await read(s, 'obligations');
  assert.equal(perYear, oys(150) + oys(170) + oys(200), '15% + 17% + 20% of 1,000 each');
  // V3 is on the 30-second term: a relock to the 4-second term would end earlier, so it is refused.
  assert.equal(await fails(V3, s, 'relock', [0n]), 'ShorterLock');
  assert.equal(await fails(V1, s, 'relock', [7n]), 'BadTerm');
  // V1 (15%, 4 s) moves to the 30-second term at 20%.
  const rr = await send(V1, s, 'relock', [2n]);
  const v1 = await stateOf(s, V1.account.address);
  assert.equal(v1.term, 2);
  assert.equal(v1.lockUntil, (await blockTime(rr)) + 30n);
  assert.equal(await read(s, 'aprOf', [V1.account.address]), 2000n);
  assert.equal(await fails(V1, s, 'requestExit'), 'StillLocked', 'locked again for the new term');
  // A candidate that is still pending can leave at once whatever its term.
  const pend = await deploy({}, 0n);
  await send(V1, pend, 'register', [newAddr(), 'Clinic P', 2n], oys(1000));
  await send(V1, pend, 'requestExit');
  await send(V1, pend, 'withdraw');
  assert.equal((await stateOf(pend, V1.account.address)).statusName, 'Withdrawn');
  // The registrar can still remove a locked validator (after the vote that took it out).
  await send(REG, s, 'remove', [V3.account.address, 'agreement ended']);
  assert.equal((await stateOf(s, V3.account.address)).statusName, 'Exiting');
  record('terms', '15/17/20% exact per term, relock, no shorter lock, pending exits, forced removal');
});

test('rewards count at most the reward cap of a stake, so the pool cost is bounded', async () => {
  const s = await deploy({ maxValidators: 2n, rewardCap: oys(1000) }, oys(100));
  assert.equal(await read(s, 'maxYearlyRewards'), oys(400), '2 slots x 1,000 x 20%');
  await send(V1, s, 'register', [newAddr(), 'Big bond', 2n], oys(3000));
  const ra = await send(REG, s, 'activate', [V1.account.address]);
  await sleep(3000);
  const rc = await send(V1, s, 'claim');
  const paid = parseEventLogs({ abi: K.abi, logs: rc.logs, eventName: 'RewardsClaimed' })[0].args.amount;
  const dt = (await blockTime(rc)) - (await blockTime(ra));
  assert.equal(paid, (oys(1000) * 2000n * dt) / (10000n * YEAR), 'a 3,000 stake earns like a 1,000 stake');
  const [, perYear] = await read(s, 'obligations');
  assert.equal(perYear, oys(200));
  record('cap', '3,000 bond earns on 1,000; max yearly rewards bounded');
});
