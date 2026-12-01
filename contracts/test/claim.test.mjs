import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeDeployData, getAddress, parseEventLogs } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';
import { buildClaimTree, verifyClaim, readClaimList, ClaimListError } from '../scripts/claim-tree.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(HERE, '..', 'artifacts');
const RESULTS = path.resolve(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const K = art('OysBioClaim');
const DAY = 86400;
const YEAR = 365 * DAY;
const results = { startedAt: new Date().toISOString(), checks: [] };

let C;
let S;
let T;
let U;

const newAddr = () => privateKeyToAccount(generatePrivateKey()).address;
const rnd = (n) => Math.floor(Math.random() * n);
const randomList = (n) => Array.from({ length: n }, () => ({ account: newAddr(), amount: oys(1 + rnd(1000)) + BigInt(rnd(1e9)) }));
async function chainTime() {
  return Number((await C.pub.getBlock()).timestamp);
}
async function deploy(name, args, value = 0n) {
  const a = art(name);
  const hash = await S.deployContract({ abi: a.abi, bytecode: a.bytecode, args, value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', `deploy ${name}`);
  return r.contractAddress;
}
const read = (address, functionName, args = []) => C.pub.readContract({ address, abi: K.abi, functionName, args });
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
async function claim(address, account, c, wallet = T) {
  const hash = await wallet.writeContract({ address, abi: K.abi, functionName: 'claim', args: [account, BigInt(c.amount), c.proof], gas: 300_000n });
  return C.pub.waitForTransactionReceipt({ hash });
}
async function claimError(address, account, amount, proof) {
  try {
    await C.pub.simulateContract({ address, abi: K.abi, functionName: 'claim', args: [account, BigInt(amount), proof], account: T.account });
  } catch (e) {
    return errorName(e);
  }
  return 'no error';
}
async function deployError(args) {
  try {
    await C.pub.call({ account: S.account, data: encodeDeployData({ abi: K.abi, bytecode: K.bytecode, args }) });
  } catch (e) {
    return errorName(e);
  }
  return 'no error';
}
function model(amount, { start, launchPercent, times }, t) {
  if (t < start) return 0n;
  const due = times.filter((x) => x <= t).length;
  if (due === times.length) return amount;
  const atLaunch = (amount * BigInt(launchPercent)) / 100n;
  return atLaunch + ((amount - atLaunch) * BigInt(due)) / BigInt(times.length);
}

before(async () => {
  C = await startChain({ port: 32806, accounts: 4 });
  [S, T, U] = C.wallets;
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'claim.json'), JSON.stringify({ ...results, finishedAt: new Date().toISOString() }, null, 2) + '\n');
  if (C) await C.stop();
});

test('claim list: every proof verifies, any change breaks it, the root does not depend on the order, bad lists are refused', () => {
  for (const n of [1, 2, 3, 7, 64, 333]) {
    const list = randomList(n);
    const t = buildClaimTree(list);
    assert.equal(t.count, n);
    assert.equal(t.total, list.reduce((s, e) => s + e.amount, 0n));
    for (const e of list) {
      const c = t.claims[e.account];
      assert.ok(verifyClaim(t.root, e.account, c.amount, c.proof), `proof for ${n}`);
      assert.ok(!verifyClaim(t.root, e.account, BigInt(c.amount) + 1n, c.proof), 'another amount fails');
    }
    if (n > 1) {
      const [a, b] = list;
      assert.ok(!verifyClaim(t.root, a.account, t.claims[b.account].amount, t.claims[b.account].proof), 'another account\'s proof fails');
    }
    assert.equal(buildClaimTree([...list].reverse()).root, t.root, 'same root in any order');
  }
  const a = newAddr();
  assert.throws(() => buildClaimTree([{ account: a, amount: 1n }, { account: a.toLowerCase(), amount: 2n }]), ClaimListError, 'duplicate');
  assert.throws(() => buildClaimTree([{ account: a, amount: 0n }]), ClaimListError, 'zero amount');
  assert.throws(() => buildClaimTree([{ account: '0x1234', amount: 1n }]), ClaimListError, 'bad address');
  assert.throws(() => buildClaimTree([]), ClaimListError, 'empty');
  const f = path.join(fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'claim-list-')), 'list.csv');
  fs.writeFileSync(f, `address,amount\n${a},1250.5\n\n${newAddr()},1\n`);
  const rows = readClaimList(f);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].amount, oys('1250.5'));
  fs.rmSync(path.dirname(f), { recursive: true, force: true });
  results.checks.push('claim list');
});

test('constructor refuses a zero root or sweep address, more than 50% at launch, bad dates, and a sweep less than a year after the last release', async () => {
  const now = await chainTime();
  const root = buildClaimTree(randomList(3)).root;
  const times = [now + DAY, now + 2 * DAY];
  const ok = [root, BigInt(now), 25n, times.map(BigInt), BigInt(times[1] + YEAR), newAddr()];
  assert.equal(await deployError(ok), 'no error');
  const mut = (i, v) => ok.map((x, k) => (k === i ? v : x));
  assert.equal(await deployError(mut(0, '0x' + '0'.repeat(64))), 'ZeroRoot');
  assert.equal(await deployError(mut(5, '0x0000000000000000000000000000000000000000')), 'ZeroSweepTo');
  assert.equal(await deployError(mut(2, 51n)), 'BadSchedule', '> 50% at launch');
  assert.equal(await deployError(mut(3, [])), 'BadSchedule', 'no dates');
  assert.equal(await deployError(mut(3, [BigInt(times[1]), BigInt(times[0])])), 'BadSchedule', 'unsorted');
  assert.equal(await deployError(mut(3, [BigInt(times[0]), BigInt(times[0])])), 'BadSchedule', 'repeated date');
  assert.equal(await deployError(mut(1, BigInt(times[0] + 1))), 'BadSchedule', 'start after the first date');
  assert.equal(await deployError(mut(4, BigInt(times[1] + YEAR - 1))), 'BadSchedule', 'sweep too early');
  results.checks.push('constructor checks');
});

test('claiming: launch part plus the due monthly parts; anyone claims for an account, the coins go only to it; claims match an independent model', async () => {
  const now = await chainTime();
  const sched = { start: now - 100 * DAY, launchPercent: 25, times: [now - 60 * DAY, now - 30 * DAY, now + 30 * DAY, now + 60 * DAY] };
  const list = randomList(25);
  const t = buildClaimTree(list);
  const sweepTo = newAddr();
  const addr = await deploy('OysBioClaim', [t.root, BigInt(sched.start), 25n, sched.times.map(BigInt), BigInt(sched.times[3] + YEAR + 10), sweepTo], t.total);
  assert.equal(await read(addr, 'merkleRoot'), t.root);
  assert.equal(await C.pub.getBalance({ address: addr }), t.total);
  const [a, ...rest] = list;
  const ca = t.claims[a.account];
  assert.equal(await read(addr, 'verify', [a.account, BigInt(ca.amount), ca.proof]), true);
  assert.equal(await read(addr, 'verify', [a.account, BigInt(ca.amount) - 1n, ca.proof]), false);
  const now2 = await chainTime();
  const due = model(a.amount, sched, now2 + 5);
  assert.equal(due, a.amount / 4n + ((a.amount - a.amount / 4n) * 2n) / 4n, '25% + 2 of 4 parts of the rest');
  const before = await C.pub.getBalance({ address: T.account.address });
  const rc = await claim(addr, a.account, ca);
  assert.equal(rc.status, 'success');
  assert.equal(await C.pub.getBalance({ address: a.account }), due);
  assert.ok((await C.pub.getBalance({ address: T.account.address })) < before, 'the caller only pays gas');
  const ev = parseEventLogs({ abi: K.abi, logs: rc.logs, eventName: 'Claimed' });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].args.amount, due);
  assert.equal(await claimError(addr, a.account, ca.amount, ca.proof), 'NothingToClaim', 'twice in the same period');
  assert.equal(await claimError(addr, a.account, BigInt(ca.amount) * 2n, ca.proof), 'InvalidProof', 'a bigger amount');
  assert.equal(await claimError(addr, newAddr(), ca.amount, ca.proof), 'InvalidProof', 'an account that is not listed');
  assert.equal(await claimError(addr, rest[0].account, ca.amount, ca.proof), 'InvalidProof', 'another account\'s proof');
  let sum = due;
  for (const e of rest) {
    const c = t.claims[e.account];
    const r = await claim(addr, e.account, c, U);
    assert.equal(r.status, 'success');
    const block = await C.pub.getBlock({ blockNumber: r.blockNumber });
    const want = model(e.amount, sched, Number(block.timestamp));
    assert.equal(await C.pub.getBalance({ address: e.account }), want, 'model');
    sum += want;
  }
  assert.equal(await read(addr, 'totalClaimed'), sum);
  assert.equal(await C.pub.getBalance({ address: addr }), t.total - sum);
  assert.equal(await claimError(addr, a.account, ca.amount, ca.proof), 'NothingToClaim');
  await assert.rejects(C.pub.simulateContract({ address: addr, abi: K.abi, functionName: 'sweep', account: T.account }), (e) => errorName(e) === 'TooEarly');
  results.checks.push('claims');
});

test('after the last release everything is claimable; the sweep sends what was never claimed to the Safe and ends claiming', async () => {
  const now = await chainTime();
  const sched = { start: now - 900 * DAY, launchPercent: 0, times: [now - 800 * DAY, now - 700 * DAY] };
  const list = randomList(5);
  const t = buildClaimTree(list);
  const sweepTo = newAddr();
  const addr = await deploy('OysBioClaim', [t.root, BigInt(sched.start), 0n, sched.times.map(BigInt), BigInt(now - 300 * DAY), sweepTo], t.total);
  for (const e of list.slice(0, 2)) {
    assert.equal((await claim(addr, e.account, t.claims[e.account])).status, 'success');
    assert.equal(await C.pub.getBalance({ address: e.account }), e.amount, 'the whole amount');
  }
  const unclaimed = list.slice(2).reduce((s, e) => s + e.amount, 0n);
  const h = await T.writeContract({ address: addr, abi: K.abi, functionName: 'sweep', gas: 200_000n });
  assert.equal((await C.pub.waitForTransactionReceipt({ hash: h })).status, 'success');
  assert.equal(await C.pub.getBalance({ address: sweepTo }), unclaimed, 'the unclaimed rest goes to sweepTo');
  assert.equal(await C.pub.getBalance({ address: addr }), 0n);
  assert.equal(await read(addr, 'swept'), true);
  const c = t.claims[list[3].account];
  assert.equal(await claimError(addr, list[3].account, c.amount, c.proof), 'ClaimEnded');
  const late = await T.sendTransaction({ to: addr, value: 7n });
  await C.pub.waitForTransactionReceipt({ hash: late });
  const h2 = await T.writeContract({ address: addr, abi: K.abi, functionName: 'sweep', gas: 200_000n });
  assert.equal((await C.pub.waitForTransactionReceipt({ hash: h2 })).status, 'success');
  assert.equal(await C.pub.getBalance({ address: sweepTo }), unclaimed + 7n, 'coins sent after the sweep can still be swept to the Safe');
  assert.equal(await C.pub.getBalance({ address: addr }), 0n);
  results.checks.push('sweep');
});

test('reentrancy: a recipient that claims again while receiving gets exactly one payment', async () => {
  const R = art('ClaimReentrant');
  const hash = await S.deployContract({ abi: R.abi, bytecode: R.bytecode });
  const mock = getAddress((await C.pub.waitForTransactionReceipt({ hash })).contractAddress);
  const now = await chainTime();
  const amount = oys(1000);
  const t = buildClaimTree([{ account: mock, amount }, ...randomList(3)]);
  const addr = await deploy('OysBioClaim', [t.root, BigInt(now - 10 * DAY), 50n, [BigInt(now - 5 * DAY), BigInt(now + 5 * DAY)], BigInt(now + 5 * DAY + YEAR), newAddr()], t.total);
  const c = t.claims[mock];
  const h1 = await S.writeContract({ address: mock, abi: R.abi, functionName: 'setClaim', args: [amount, c.proof] });
  await C.pub.waitForTransactionReceipt({ hash: h1 });
  assert.equal((await claim(addr, mock, c)).status, 'success');
  const want = amount / 2n + amount / 4n;
  assert.equal(await C.pub.getBalance({ address: mock }), want, 'one payment');
  assert.equal(await C.pub.readContract({ address: mock, abi: R.abi, functionName: 'reenteredOk' }), false, 'the inner claim found nothing');
  assert.equal(await read(addr, 'claimed', [mock]), want);
  results.checks.push('reentrancy');
});

test('a round funded after deployment (airdrop): receive() takes the OYS, claims work the same', async () => {
  const now = await chainTime();
  const list = randomList(4);
  const t = buildClaimTree(list);
  const addr = await deploy('OysBioClaim', [t.root, BigInt(now - DAY), 0n, [BigInt(now - 1)], BigInt(now + YEAR), newAddr()]);
  assert.equal(await C.pub.getBalance({ address: addr }), 0n);
  const h = await S.sendTransaction({ to: addr, value: t.total });
  await C.pub.waitForTransactionReceipt({ hash: h });
  for (const e of list) assert.equal((await claim(addr, e.account, t.claims[e.account])).status, 'success');
  assert.equal(await C.pub.getBalance({ address: addr }), 0n, 'everything claimed');
  results.checks.push('funded later');
});
