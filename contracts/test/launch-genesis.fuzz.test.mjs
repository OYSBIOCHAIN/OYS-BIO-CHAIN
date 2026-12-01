import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, getAddress, keccak256, parseEther, pad } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildLaunch, addMonthsUTC, PlanError, ROLE, roleSlot } from '../scripts/launch-genesis.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const mainnet = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'network.json'), 'utf8'));
let seed = 0x5eed1234;
const rnd = (n) => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) % n;
};
const key = () => '0x1' + Array.from({ length: 63 }, () => '0123456789abcdef'[rnd(16)]).join('');
const SENTINEL = '0x0000000000000000000000000000000000000001';
const mapSlot = (k, slot) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [k, BigInt(slot)]));

test('addMonthsUTC: 20,000 random dates and month counts', () => {
  const dim = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  for (let i = 0; i < 20000; i++) {
    const d = new Date(Date.UTC(2026 + rnd(10), rnd(12), 1 + rnd(31), rnd(24), rnd(60), rnd(60)));
    const months = rnd(121);
    const r = addMonthsUTC(d, months);
    const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
    assert.equal(r.getUTCFullYear() * 12 + r.getUTCMonth(), total, 'calendar month');
    assert.equal(r.getUTCDate(), Math.min(d.getUTCDate(), dim(r.getUTCFullYear(), r.getUTCMonth())), 'day clamped to the month');
    assert.equal(r.getUTCHours() * 3600 + r.getUTCMinutes() * 60 + r.getUTCSeconds(), d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(), 'time of day kept');
    if (months > 0) assert.ok(addMonthsUTC(d, months) > addMonthsUTC(d, months - 1), 'strictly increasing');
  }
});

test('random plans: exact supply, exact Safe storage, no collisions, deterministic', () => {
  const net = { ...mainnet, chainId: 69797 };
  let refused = 0;
  let withTimelock = 0;
  for (let round = 0; round < 300; round++) {
    const people = Array.from({ length: 2 + rnd(9) }, () => privateKeyToAccount(key()).address);
    const allocations = {};
    for (const a of net.allocations) {
      const owners = [...new Set(Array.from({ length: 2 + rnd(5) }, () => people[rnd(people.length)]))];
      const threshold = rnd(10) === 0 ? (rnd(2) ? 1 : owners.length + 1) : 2 + rnd(Math.max(owners.length - 1, 1));
      allocations[a.key] = { safe: { owners, threshold } };
      if (rnd(2)) {
        const from = 1 + rnd(24);
        const v = { months: [from, from + rnd(60)] };
        if (rnd(2)) v.offsetDays = rnd(20) === 0 ? 28 + rnd(5) : rnd(28);
        if (rnd(3) === 0) v.atLaunchPercent = rnd(20) === 0 ? 51 + rnd(40) : rnd(51);
        allocations[a.key].vesting = v;
      }
      if (rnd(2) === 0) allocations[a.key].timelock = true;
    }
    const keys = net.allocations.map((a) => a.key);
    const gasFrom = keys[rnd(keys.length)];
    const plan = { launchDate: new Date(Date.UTC(2027, rnd(12), 1 + rnd(28))).toISOString(), validators: Array.from({ length: 1 + rnd(7) }, () => privateKeyToAccount(key()).address), allocations, gasFunding: { from: gasFrom } };
    const anyTimelock = Object.values(allocations).some((x) => x.timelock);
    if (anyTimelock && rnd(5)) {
      const gOwners = [...new Set(Array.from({ length: 2 + rnd(3) }, () => people[rnd(people.length)]))];
      plan.governance = { guardian: { owners: gOwners, threshold: 1 + rnd(gOwners.length) } };
    }
    const g0 = plan.governance && plan.governance.guardian;
    const badVesting = (v) => !!v && ((v.offsetDays != null && v.offsetDays > 27) || (v.atLaunchPercent != null && v.atLaunchPercent > 50));
    const bad = Object.values(allocations).some((x) => x.safe.owners.length < 2 || x.safe.threshold < 2 || x.safe.threshold > x.safe.owners.length || badVesting(x.vesting))
      // gas may come from the part free at launch of a vesting allocation, not from a timelock
      || (!!allocations[gasFrom].vesting && (!!allocations[gasFrom].timelock || !(allocations[gasFrom].vesting.atLaunchPercent > 0)))
      || (anyTimelock && (!g0 || g0.owners.length < 2));
    const gt = 1_800_000_000 + round;
    let r;
    try {
      r = buildLaunch({ net, plan, genesisTime: gt, forbidden: new Map() });
    } catch (e) {
      assert.ok(e instanceof PlanError, e.message);
      assert.ok(bad, `refused a valid plan: ${e.message}`);
      refused++;
      continue;
    }
    assert.ok(!bad, 'accepted a plan with a bad Safe');
    if (r.guardian) withTimelock++;
    const g = r.genesis;
    const sum = Object.values(g.alloc).reduce((s, e) => s + BigInt(e.balance), 0n);
    assert.equal(sum, parseEther(String(net.totalSupply)), 'exact total supply');
    for (const x of r.allocs) {
      const st = g.alloc[x.safe.toLowerCase().slice(2)].storage;
      assert.equal(BigInt(st[pad('0x3', { size: 32 })]), BigInt(x.owners.length), 'owner count');
      assert.equal(BigInt(st[pad('0x4', { size: 32 })]), BigInt(x.threshold), 'threshold');
      let cur = SENTINEL;
      const seen = [];
      for (let i = 0; i <= x.owners.length; i++) {
        const next = '0x' + st[mapSlot(cur, 2)].slice(-40);
        if (next.toLowerCase() === SENTINEL) break;
        seen.push(next.toLowerCase());
        cur = next;
      }
      assert.deepEqual(seen, x.owners.map((o) => o.toLowerCase()));
      const gas = x.key === gasFrom ? r.gasTotal : 0n;
      const free = x.vesting ? x.vesting.atLaunch - gas : x.amount - gas;
      assert.equal(BigInt(g.alloc[x.safe.toLowerCase().slice(2)].balance), x.timelock ? 0n : free, 'Safe balance');
      if (x.timelock) {
        const tl = g.alloc[x.timelock.address.toLowerCase().slice(2)];
        assert.equal(BigInt(tl.balance), free, 'timelock holds the free part');
        assert.equal(BigInt(tl.storage[pad('0x2', { size: 32 })]), 172800n, '48 hours');
        assert.equal(BigInt(tl.storage[roleSlot(ROLE.PROPOSER, x.safe)]), 1n);
        assert.equal(BigInt(tl.storage[roleSlot(ROLE.CANCELLER, r.guardian.safe)]), 1n);
        assert.equal(tl.storage[roleSlot(ROLE.PROPOSER, r.guardian.safe)], undefined, 'the guardian never proposes');
        assert.equal(BigInt(g.alloc[x.safe.toLowerCase().slice(2)].balance), 0n);
      }
      if (x.vesting) {
        const vs = g.alloc[x.vesting.address.toLowerCase().slice(2)];
        assert.equal(BigInt(vs.balance) + x.vesting.atLaunch, x.amount, 'vesting holds the locked part');
        assert.equal(getAddress('0x' + vs.storage[pad('0x0', { size: 32 })].slice(-40)), x.timelock ? x.timelock.address : x.safe, 'beneficiary: timelock if any, else Safe');
        assert.equal(BigInt(vs.storage[pad('0x2', { size: 32 })]), BigInt(x.vesting.times.length));
        for (let i = 1; i < x.vesting.times.length; i++) assert.ok(x.vesting.times[i] > x.vesting.times[i - 1], 'dates increase');
      }
    }
    assert.equal(new Set(Object.keys(g.alloc)).size, Object.keys(g.alloc).length);
    const again = buildLaunch({ net, plan, genesisTime: gt, forbidden: new Map() });
    assert.equal(JSON.stringify(again.genesis), JSON.stringify(g), 'deterministic');
  }
  assert.ok(refused > 0 && refused < 300, `${refused} of 300 random plans refused`);
  assert.ok(withTimelock > 10, `${withTimelock} accepted plans with timelocks`);
});
