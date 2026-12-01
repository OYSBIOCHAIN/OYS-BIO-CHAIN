import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeAbiParameters, encodeFunctionData, formatEther, getAddress, keccak256, pad, parseEther, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from './devchain.mjs';
import { buildLaunch, outputs, genesisHash, localKeyAddresses, addMonthsUTC, loadSafe, PlanError, ROLE, roleSlot } from '../scripts/launch-genesis.mjs';
import { TIMELOCK_ABI, actions, scheduleTx, executeTx, cancelTx, saltOf } from '../../explorer/web/src/lib/governance-core.js';
import { SAFE_ABI, FACTORY_ABI, safeTxTypedData, packSignatures, execCall } from '../../explorer/web/src/lib/multisig-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RESULTS = path.join(HERE, '..', 'results');
const V = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', 'OysBioVesting.json'), 'utf8'));
const TL = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', 'OysBioTimelock.json'), 'utf8'));
const K = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', 'OysBioClaim.json'), 'utf8'));
const PROV = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'vendor', 'safe-1.4.1', 'PROVENANCE.json'), 'utf8'));
const SENTINEL = '0x0000000000000000000000000000000000000001';
const FALLBACK_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const mapSlot = (key, slot) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [key, BigInt(slot)]));

const validatorKey = generatePrivateKey();
const ownerKeys = Array.from({ length: 5 }, () => generatePrivateKey());
const O = ownerKeys.map((k) => privateKeyToAccount(k).address);
const mainnet = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'network.json'), 'utf8'));
const net = { ...mainnet, chainId: 69789, blockPeriodSeconds: 0 };
const now = new Date();
const launchDate = new Date(addMonthsUTC(now, -9).getTime() - 10 * 86400000);
const privateTotal = parseEther(String((net.totalSupply * net.allocations.find((a) => a.key === 'private').percent) / 100));
const buyers = Array.from({ length: 20 }, (_, i) => ({ account: privateKeyToAccount(generatePrivateKey()).address, amount: parseEther(String(10000 + i * 1234)) }));
buyers.at(-1).amount = privateTotal - buyers.slice(0, -1).reduce((s, b) => s + b.amount, 0n);
const plan = {
  launchDate: launchDate.toISOString(),
  validators: [privateKeyToAccount(validatorKey).address],
  allocations: {
    ecosystem: { safe: { owners: [O[0], O[1], O[2]], threshold: 2 }, timelock: true, vesting: { months: [1, 48] } },
    treasury: { safe: { owners: [O[0], O[1], O[2]], threshold: 2 }, timelock: true, vesting: { months: [9, 44], offsetDays: 2 } },
    team: { safe: { owners: [O[0], O[3], O[4]], threshold: 3 }, vesting: { months: [13, 48], offsetDays: 19 } },
    private: { safe: { owners: [O[2], O[3], O[4]], threshold: 2 }, vesting: { months: [7, 30], offsetDays: 4 }, claim: { entries: buyers } },
    liquidity: { safe: { owners: [O[1], O[2]], threshold: 2 }, vesting: { months: [1, 24], offsetDays: 6, atLaunchPercent: 40 } },
    mining: { safe: { owners: [O[0], O[1], O[3]], threshold: 2 }, timelock: true, vesting: { months: [1, 36], offsetDays: 1, atLaunchPercent: 3 } },
    staking: { safe: { owners: [O[1], O[3], O[4]], threshold: 2 }, timelock: true, vesting: { months: [1, 47], offsetDays: 3, atLaunchPercent: 2 } },
    public: { safe: { owners: [O[1], O[2], O[3]], threshold: 2 }, vesting: { months: [2, 10], offsetDays: 9, atLaunchPercent: 20 } },
    airdrop: { safe: { owners: [O[0], O[1], O[4]], threshold: 2 }, vesting: { months: [5, 22], offsetDays: 14 } },
    advisors: { safe: { owners: [O[0], O[3], O[4]], threshold: 2 }, vesting: { months: [16, 39], offsetDays: 21 } },
    // holder staking (4%, tokenomics of 26 November 2026), with the mainnet terms: timelocked, months 1 to 48
    holders: { safe: { owners: [O[0], O[2], O[4]], threshold: 2 }, timelock: true, vesting: { months: [1, 48], offsetDays: 5 } },
  },
  governance: { timelockDelayHours: 48, guardian: { owners: [O[3], O[4]], threshold: 2 } },
  gasFunding: { from: 'liquidity', amount: '1' },
};
async function fromSafe(safeAddr, tx, signers) {
  const nonce = await C.pub.readContract({ address: safeAddr, abi: SAFE_ABI, functionName: 'nonce' });
  const t = { ...tx, nonce };
  const td = safeTxTypedData({ chainId: C.chain.id, safe: safeAddr, tx: t });
  const sigs = [];
  for (const i of signers) sigs.push({ owner: O[i], signature: await privateKeyToAccount(ownerKeys[i]).signTypedData(td) });
  const c = execCall({ safe: safeAddr, tx: t, signatures: packSignatures(sigs, { threshold: signers.length }).signatures });
  const hash = await C.wallets[2].sendTransaction({ to: c.to, data: c.data, gas: 1_000_000n });
  return C.pub.waitForTransactionReceipt({ hash });
}
const results = { startedAt: new Date().toISOString(), checks: [] };

let C;
let R;
let OUT;
let HASH;
const A = (key) => R.allocs.find((x) => x.key === key);
const errName = (e, abi) => {
  for (let x = e; x; x = x.cause) {
    const d = typeof x.data === 'string' ? x.data : null;
    if (d && d.length >= 10) {
      try {
        return decodeErrorResult({ abi, data: d }).errorName;
      } catch {
        return d;
      }
    }
  }
  return e.shortMessage || e.message;
};

before(async () => {
  R = buildLaunch({ net, plan });
  HASH = genesisHash(R.genesis);
  OUT = outputs(net, R, HASH);
  C = await startChain({ port: 32792, genesis: R.genesis, validatorKey, keys: ownerKeys });
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  if (OUT) fs.writeFileSync(path.join(RESULTS, 'launch-genesis-manifest.md'), OUT.markdown);
  if (C) await C.stop();
});

test('plan checks: DEV and work-PC keys, single-signature Safes and missing allocations are refused', () => {
  const local = localKeyAddresses();
  assert.ok(local.size >= 5, `keys on this PC found (${local.size})`);
  const [devAddr, where] = [...local.entries()].find(([, w]) => w.includes('DEV allocation')) || [...local.entries()][0];
  const bad = (mut) => {
    const p = structuredClone(plan);
    mut(p);
    try {
      buildLaunch({ net, plan: p });
    } catch (e) {
      assert.ok(e instanceof PlanError, e.message);
      return e.message;
    }
    return null;
  };
  assert.match(bad((p) => (p.allocations.treasury.safe.owners[0] = devAddr)) || '', /held on this PC/, `owner ${devAddr} (${where})`);
  assert.match(bad((p) => (p.validators = [devAddr])) || '', /held on this PC/);
  assert.match(bad((p) => (p.allocations.treasury.safe.threshold = 1)) || '', /threshold/);
  assert.match(bad((p) => (p.allocations.treasury.safe.owners = [O[0]])) || '', /at least 2 owners/);
  assert.match(bad((p) => delete p.allocations.team) || '', /allocations\.team is missing/);
  assert.match(bad((p) => (p.allocations.treasury.safe.owners[1] = '0x0000000000000000000000000000000000000000')) || '', /not a filled-in address/);
  assert.match(bad((p) => (p.allocations.treasury.safe.owners[1] = O[1].toLowerCase().replace(/^0x(.)/, '0xF'))) || '', /checksum|filled-in/);
  assert.match(bad((p) => (p.launchDate = '2027-06-01')) || '', /time zone/);
  assert.match(bad((p) => delete p.governance) || '', /guardian Safe needs at least 2 owners/, 'timelocks need a guardian');
  assert.match(bad((p) => (p.governance.timelockDelayHours = 1)) || '', /between 24 and 720/);
  assert.match(bad((p) => (p.governance.guardian.owners[0] = devAddr)) || '', /held on this PC/);
  assert.match(bad((p) => (p.allocations.public.vesting.atLaunchPercent = 60)) || '', /atLaunchPercent/);
  assert.match(bad((p) => (p.allocations.private.vesting.offsetDays = 28)) || '', /offsetDays/);
  assert.match(bad((p) => (p.allocations.private.vesting.months = [0, 12])) || '', /vesting\.months/);
  assert.match(bad((p) => (p.gasFunding.from = 'treasury')) || '', /without vesting/);
  assert.match(bad((p) => (p.allocations.private.claim.entries = p.allocations.private.claim.entries.slice(1))) || '', /adds up to/, 'the buyer list must cover the allocation exactly');
  assert.match(bad((p) => (p.allocations.private.timelock = true)) || '', /cannot also go through a timelock/);
  assert.match(bad((p) => (p.allocations.private.claim.entries[0].account = devAddr)) || '', /held on this PC/, 'no DEV key among the buyers');
  const p2 = structuredClone(plan);
  p2.allocations.team.vesting.months = [7, 31];
  assert.ok(buildLaunch({ net, plan: p2 }).warnings.some((w) => /^team: /.test(w)), 'warns when launch.json and the planned schedule in network.json differ');
  assert.ok(!R.warnings.some((w) => /network.json plans/.test(w)), 'the test plan matches the planned schedule');
  assert.ok(!R.warnings.some((w) => /Timelock delay|Guardian Safe threshold 1/.test(w)), 'no governance warning for 48 h and a 2-of-2 guardian');
  assert.ok(R.warnings.some((w) => /OYS-52/.test(w)), 'warns when there are fewer than 4 validators');
  results.checks.push('plan checks');
});

test('genesis: exactly the total supply; vesting dates are calendar months after launch, shifted per allocation', () => {
  const sum = Object.values(R.genesis.alloc).reduce((s, e) => s + BigInt(e.balance), 0n);
  assert.equal(sum, parseEther(String(net.totalSupply)));
  assert.equal(net.totalSupply, 100000000, '100 million OYS');
  const lengths = Object.fromEntries(R.allocs.filter((x) => x.vesting).map((x) => [x.key, x.vesting.dates.length]));
  assert.deepEqual(lengths, { ecosystem: 48, treasury: 36, private: 24, team: 36, liquidity: 24, mining: 36, staking: 47, public: 9, airdrop: 18, advisors: 24, holders: 48 });
  assert.equal(A('private').vesting.dates[0].toISOString(), new Date(addMonthsUTC(launchDate, 7).getTime() + 4 * 86400000).toISOString(), 'cliff 6 months, released 4 days after the monthly date');
  assert.equal(A('team').vesting.dates[0].toISOString(), new Date(addMonthsUTC(launchDate, 13).getTime() + 19 * 86400000).toISOString(), 'cliff 12 months');
  assert.equal(A('advisors').vesting.dates[0].toISOString(), new Date(addMonthsUTC(launchDate, 16).getTime() + 21 * 86400000).toISOString(), 'cliff 15 months');
  const days = R.allocs.filter((x) => x.vesting).map((x) => x.vesting.offsetDays);
  assert.equal(new Set(days).size, days.length, 'no two allocations release on the same day');
  assert.equal(addMonthsUTC(new Date('2027-01-31T00:00:00Z'), 1).toISOString(), '2027-02-28T00:00:00.000Z');
  assert.equal(addMonthsUTC(new Date('2028-01-31T12:00:00Z'), 1).toISOString(), '2028-02-29T12:00:00.000Z');
  assert.equal(addMonthsUTC(new Date('2027-06-15T00:00:00Z'), 24).toISOString(), '2029-06-15T00:00:00.000Z');
  assert.equal(R.gasOwners.length, 5);
  assert.equal(A('treasury').safeBalance, 0n, 'timelocked: the Safe holds nothing');
  assert.equal(A('treasury').timelock.balance, 0n, 'vested into the timelock: nothing free at launch');
  assert.equal(A('treasury').vesting.beneficiary, A('treasury').timelock.address, 'treasury vests into its timelock');
  assert.equal(A('ecosystem').vesting.beneficiary, A('ecosystem').timelock.address);
  assert.equal(A('ecosystem').vesting.amount, A('ecosystem').amount);
  assert.equal(A('liquidity').safeBalance, (A('liquidity').amount * 40n) / 100n - parseEther('5'), 'the liquidity Safe holds the 40% for the first pool and pays the owners\' gas from it');
  assert.equal(A('public').safeBalance, A('public').amount / 5n, '20% of the public sale free at launch');
  assert.equal(A('public').vesting.amount, (A('public').amount * 4n) / 5n);
  assert.equal(A('mining').timelock.balance, (A('mining').amount * 3n) / 100n, 'about a month of mining rewards in its timelock at launch');
  assert.equal(A('staking').vesting.beneficiary, A('staking').timelock.address);
  const free = R.allocs.reduce((s, x) => s + x.safeBalance + (x.timelock ? x.timelock.balance : 0n), 0n) + R.gasTotal;
  assert.equal(free, parseEther('5280000'), '5.28 million at launch: 4M for the first pool, 20% of the public sale, about a month of mining (120,000) and validator rewards (160,000) in their timelocks');
  assert.ok(!Object.keys(R.genesis.alloc).some((a) => localKeyAddresses().has(getAddress('0x' + a))), 'no address with a key on this PC');
  results.checks.push('total supply and dates');
});

test('the node starts from it; genesis hash in the manifest is the chain\'s block 0', async () => {
  assert.match(HASH, /^0x[0-9a-f]{64}$/);
  const b0 = await C.pub.getBlock({ blockNumber: 0n });
  assert.equal(b0.hash, HASH);
  assert.equal(OUT.manifest.genesisHash, HASH);
  assert.ok(OUT.markdown.includes(HASH));
  results.checks.push('genesis hash');
});

test('Safe 1.4.1 at the canonical addresses with the canonical code; singleton cannot be set up', async () => {
  const safe = loadSafe();
  for (const k of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly']) {
    const code = await C.pub.getCode({ address: safe[k].canonical });
    assert.equal(keccak256(code), PROV.contracts[k].runtimeCodeHash, k);
    assert.equal(safe[k].canonical, getAddress(PROV.contracts[k].canonicalEthereum));
  }
  assert.equal(BigInt(await C.pub.getStorageAt({ address: safe.SafeL2.canonical, slot: pad('0x4', { size: 32 }) })), 1n, 'singleton threshold 1, as its constructor sets');
  results.checks.push('canonical Safe contracts');
});

test('every allocation: its Safe has the planned owners and threshold, its OYS sits in the Safe or the vesting contract', async () => {
  for (const x of R.allocs) {
    const read = (fn) => C.pub.readContract({ address: x.safe, abi: SAFE_ABI, functionName: fn });
    assert.deepEqual(await read('getOwners'), x.owners, `${x.key} owners`);
    assert.equal(await read('getThreshold'), BigInt(x.threshold), `${x.key} threshold`);
    assert.equal(await read('VERSION'), '1.4.1');
    assert.equal(await read('nonce'), 0n);
    assert.equal(await C.pub.getBalance({ address: x.safe }), x.safeBalance, `${x.key} Safe balance`);
    if (x.vesting && x.vesting.claim) {
      const c = x.vesting.claim;
      const rc = (fn) => C.pub.readContract({ address: c.address, abi: K.abi, functionName: fn });
      assert.equal(keccak256(await C.pub.getCode({ address: c.address })), keccak256(K.deployedBytecode), `${x.key} claim code`);
      assert.equal(await rc('merkleRoot'), c.root);
      assert.equal(await rc('startTime'), c.startTime);
      assert.equal(await rc('sweepTo'), x.safe, 'unclaimed OYS go back to the Safe');
      assert.equal(await rc('sweepAfter'), c.sweepAfter);
      assert.deepEqual(await rc('releaseTimes'), x.vesting.times);
      assert.equal(await C.pub.getBalance({ address: c.address }), x.amount, `${x.key} claim balance = the whole allocation`);
    } else if (x.vesting) {
      const rv = (fn) => C.pub.readContract({ address: x.vesting.address, abi: V.abi, functionName: fn });
      assert.equal(await rv('beneficiary'), x.timelock ? x.timelock.address : x.safe, `${x.key} vests into ${x.timelock ? 'its timelock' : 'its Safe'}`);
      assert.deepEqual(await rv('releaseTimes'), x.vesting.times);
      assert.equal(await rv('released'), 0n);
      assert.equal(await C.pub.getBalance({ address: x.vesting.address }), x.vesting.amount, `${x.key} vesting balance`);
      assert.equal(keccak256(await C.pub.getCode({ address: x.vesting.address })), keccak256(V.deployedBytecode));
    }
    if (x.timelock) {
      const rt = (fn, args = []) => C.pub.readContract({ address: x.timelock.address, abi: TIMELOCK_ABI, functionName: fn, args });
      assert.equal(keccak256(await C.pub.getCode({ address: x.timelock.address })), keccak256(TL.deployedBytecode), `${x.key} timelock code`);
      assert.equal(await C.pub.getBalance({ address: x.timelock.address }), x.timelock.balance, `${x.key} timelock balance`);
      assert.equal(await rt('getMinDelay'), 172800n, '48 hours');
      assert.equal(await rt('hasRole', [ROLE.PROPOSER, x.safe]), true);
      assert.equal(await rt('hasRole', [ROLE.CANCELLER, x.safe]), true);
      assert.equal(await rt('hasRole', [ROLE.CANCELLER, R.guardian.safe]), true);
      assert.equal(await rt('hasRole', [ROLE.PROPOSER, R.guardian.safe]), false);
      assert.equal(await rt('hasRole', [ROLE.EXECUTOR, '0x0000000000000000000000000000000000000000']), true);
      assert.equal(await rt('hasRole', [ROLE.DEFAULT_ADMIN, x.timelock.address]), true);
      for (const o of O) assert.equal(await rt('hasRole', [ROLE.DEFAULT_ADMIN, o]), false);
    }
  }
  const g = (fn) => C.pub.readContract({ address: R.guardian.safe, abi: SAFE_ABI, functionName: fn });
  assert.deepEqual(await g('getOwners'), [O[3], O[4]], 'guardian Safe owners');
  assert.equal(await g('getThreshold'), 2n);
  for (const o of O.slice(1)) assert.equal(await C.pub.getBalance({ address: o }), parseEther('1'), 'gas for each owner');
  const b0 = await C.pub.getBalance({ address: O[0] });
  assert.ok(b0 > parseEther('0.99') && b0 < parseEther('1'));
  results.checks.push('allocations');
});

test('the genesis Safes are exactly what Safe\'s factory creates: same address (CREATE2 collides), same code, same storage', async () => {
  const safe = loadSafe();
  const x = A('treasury');
  const w = C.wallets[0];
  const call = (saltNonce) => ({ to: safe.SafeProxyFactory.canonical, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: 'createProxyWithNonce', args: [safe.SafeL2.canonical, x.initializer, saltNonce] }) });
  await assert.rejects(C.pub.call({ account: w.account, ...call(x.saltNonce) }), /Create2 call failed|revert/i, 'same setup and salt: the address is already the genesis Safe');
  const hash = await w.sendTransaction(call(x.saltNonce + 1n));
  const rc = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(rc.status, 'success');
  const created = getAddress('0x' + rc.logs.find((l) => l.address.toLowerCase() === safe.SafeProxyFactory.canonical.toLowerCase()).topics[1].slice(26));
  assert.equal(await C.pub.getCode({ address: created }), await C.pub.getCode({ address: x.safe }), 'same proxy code');
  const slots = [pad('0x0', { size: 32 }), pad('0x3', { size: 32 }), pad('0x4', { size: 32 }), pad('0x5', { size: 32 }), FALLBACK_SLOT, GUARD_SLOT, mapSlot(SENTINEL, 1), mapSlot(SENTINEL, 2), ...x.owners.map((o) => mapSlot(o, 2)), ...x.owners.map((o) => mapSlot(o, 1))];
  for (const s of slots) {
    assert.equal(await C.pub.getStorageAt({ address: created, slot: s }), await C.pub.getStorageAt({ address: x.safe, slot: s }), `slot ${s}`);
  }
  results.checks.push('factory equivalence');
});

test('a genesis Safe works: 2 of 2 owners move OYS out of the Liquidity Safe; one signature is not enough', async () => {
  const x = A('liquidity');
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const tx = { to, value: parseEther('1000'), data: '0x', nonce: 0n };
  const td = safeTxTypedData({ chainId: C.chain.id, safe: x.safe, tx });
  const acc = (i) => privateKeyToAccount(ownerKeys[i]);
  const one = packSignatures([{ owner: O[1], signature: await acc(1).signTypedData(td) }]);
  const c1 = execCall({ safe: x.safe, tx, signatures: one.signatures });
  await assert.rejects(C.pub.call({ account: C.wallets[0].account, to: c1.to, data: c1.data }), /GS020|revert/, 'threshold 2');
  const two = packSignatures([{ owner: O[1], signature: await acc(1).signTypedData(td) }, { owner: O[2], signature: await acc(2).signTypedData(td) }], { threshold: 2 });
  const c2 = execCall({ safe: x.safe, tx, signatures: two.signatures });
  const hash = await C.wallets[2].sendTransaction({ to: c2.to, data: c2.data });
  const rc = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(rc.status, 'success');
  assert.equal(await C.pub.getBalance({ address: to }), parseEther('1000'));
  assert.equal(await C.pub.readContract({ address: x.safe, abi: SAFE_ABI, functionName: 'nonce' }), 1n);
  results.checks.push('Safe transaction');
});

test('the genesis timelock is exactly what its constructor writes (same roles, same delay, same code)', async () => {
  const x = A('treasury');
  const hash = await C.wallets[0].deployContract({ abi: TL.abi, bytecode: TL.bytecode, args: [172800n, [x.safe], [R.guardian.safe], ['0x0000000000000000000000000000000000000000'], '0x0000000000000000000000000000000000000000'] });
  const deployed = getAddress((await C.pub.waitForTransactionReceipt({ hash })).contractAddress);
  assert.equal(await C.pub.getCode({ address: deployed }), await C.pub.getCode({ address: x.timelock.address }), 'same runtime code');
  const pairs = [];
  const who = [x.safe, R.guardian.safe, '0x0000000000000000000000000000000000000000', ...O, A('ecosystem').safe];
  for (const role of Object.values(ROLE)) for (const a of who) pairs.push([role, a]);
  for (const [role, a] of pairs) {
    const self = (addr) => (getAddress(a) === getAddress(x.timelock.address) || getAddress(a) === deployed ? addr : a);
    assert.equal(await C.pub.getStorageAt({ address: deployed, slot: roleSlot(role, self(deployed)) }), await C.pub.getStorageAt({ address: x.timelock.address, slot: roleSlot(role, self(x.timelock.address)) }), `role ${role.slice(0, 10)} for ${a}`);
  }
  assert.equal(await C.pub.getStorageAt({ address: deployed, slot: roleSlot(ROLE.DEFAULT_ADMIN, deployed) }), await C.pub.getStorageAt({ address: x.timelock.address, slot: roleSlot(ROLE.DEFAULT_ADMIN, x.timelock.address) }), 'self-admin');
  for (const slot of [0n, 1n, 2n, 3n]) assert.equal(await C.pub.getStorageAt({ address: deployed, slot: pad(toHex(slot), { size: 32 }) }), await C.pub.getStorageAt({ address: x.timelock.address, slot: pad(toHex(slot), { size: 32 }) }), `slot ${slot}`);
  results.checks.push('timelock equals constructor deployment');
});

test('treasury from genesis: the Treasury Safe queues a payment, it cannot run before 48 hours, the guardian Safe cancels it', async () => {
  const x = A('treasury');
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const action = actions.sendNative({ to, amount: '1000' });
  const salt = saltOf('Genesis treasury test payment');
  const q = scheduleTx({ timelock: x.timelock.address, action, salt });
  const one = await fromSafe(x.safe, { to: q.to, value: 0n, data: q.data }, [0]);
  assert.equal(one.status, 'reverted', 'threshold 2');
  const rc = await fromSafe(x.safe, { to: q.to, value: 0n, data: q.data }, [0, 1]);
  assert.equal(rc.status, 'success');
  const ts = await C.pub.readContract({ address: x.timelock.address, abi: TIMELOCK_ABI, functionName: 'getTimestamp', args: [q.id] });
  const b = await C.pub.getBlock({ blockNumber: rc.blockNumber });
  assert.equal(ts, b.timestamp + 172800n, 'ready in exactly 48 hours');
  const early = await C.wallets[4].sendTransaction({ ...executeTx({ timelock: x.timelock.address, action, salt }), gas: 300000n });
  assert.equal((await C.pub.waitForTransactionReceipt({ hash: early })).status, 'reverted', 'cannot run early');
  const c = cancelTx({ timelock: x.timelock.address, id: q.id });
  const cancel = await fromSafe(R.guardian.safe, { to: c.to, value: 0n, data: c.data }, [3, 4]);
  assert.equal(cancel.status, 'success', 'the guardian Safe cancels');
  assert.equal(await C.pub.readContract({ address: x.timelock.address, abi: TIMELOCK_ABI, functionName: 'getTimestamp', args: [q.id] }), 0n);
  assert.equal(await C.pub.getBalance({ address: to }), 0n);
  assert.equal(await C.pub.getBalance({ address: x.timelock.address }), x.timelock.balance, 'nothing left the treasury');
  results.checks.push('timelock from genesis');
});

test('vesting from genesis, 9 months and 10 days after launch: each allocation released exactly its due parts', async () => {
  const release = async (key) => {
    const x = A(key);
    const hash = await C.wallets[3].writeContract({ address: x.vesting.address, abi: V.abi, functionName: 'release', gas: 300000n });
    assert.equal((await C.pub.waitForTransactionReceipt({ hash })).status, 'success', `${key} release`);
    return x;
  };
  const p = A('private');
  const buyer = buyers[3];
  const proof = p.vesting.claim.tree.claims[getAddress(buyer.account)];
  const ch = await C.wallets[2].writeContract({ address: p.vesting.claim.address, abi: K.abi, functionName: 'claim', args: [buyer.account, BigInt(proof.amount), proof.proof], gas: 300000n });
  assert.equal((await C.pub.waitForTransactionReceipt({ hash: ch })).status, 'success', 'buyer claim');
  assert.equal(await C.pub.getBalance({ address: buyer.account }), (buyer.amount * 3n) / 24n, `${formatEther((buyer.amount * 3n) / 24n)} OYS to the buyer: months 7, 8 and 9 of 24`);
  assert.equal(await C.pub.getBalance({ address: p.safe }), 0n);
  const t = A('team');
  await assert.rejects(C.pub.simulateContract({ address: t.vesting.address, abi: V.abi, functionName: 'release', account: C.wallets[0].account }), (err) => errName(err, V.abi) === 'NothingToRelease', 'team: still in its 12-month cliff');
  const ad = await release('airdrop');
  assert.equal(await C.pub.getBalance({ address: ad.safe }), (ad.vesting.amount * 4n) / 18n, 'airdrop: months 5 to 8 of 18');
  const pub = await release('public');
  assert.equal(await C.pub.getBalance({ address: pub.safe }), pub.vesting.atLaunch + (pub.vesting.amount * 8n) / 9n, 'public: 20% at launch + months 2 to 9 of 9');
  const mi = await release('mining');
  assert.equal(await C.pub.getBalance({ address: mi.timelock.address }), mi.vesting.atLaunch + (mi.vesting.amount * 9n) / 36n, 'mining: about a month at launch + 9 of 36 into its timelock');
  const e = await release('ecosystem');
  assert.equal(await C.pub.getBalance({ address: e.timelock.address }), (e.vesting.amount * 9n) / 48n);
  assert.equal(await C.pub.getBalance({ address: e.safe }), 0n, 'the Ecosystem Safe itself holds nothing');
  await assert.rejects(C.pub.simulateContract({ address: e.vesting.address, abi: V.abi, functionName: 'release', account: C.wallets[0].account }), (err) => errName(err, V.abi) === 'NothingToRelease');
  results.checks.push('vesting release');
});

test('outputs for the explorer: registry with Safe contracts, genesis Safes and vesting; allocation addresses filled in; no Multi-Send', () => {
  const c = OUT.contracts;
  assert.equal(c.contracts.SafeL2.address, loadSafe().SafeL2.canonical.toLowerCase());
  assert.equal(c.contracts.SafeL2.block, 0);
  assert.equal(c.genesisSafes.length, 12, '11 allocation Safes + the guardian Safe');
  assert.equal(c.governance.timelocks.length, 5, 'ecosystem, treasury, mining, staking, holders');
  assert.equal(c.governance.delaySeconds, 172800);
  assert.equal(c.governance.guardian.address, R.guardian.safe.toLowerCase());
  assert.ok(c.governance.treasury.some((t) => t.address === A('treasury').timelock.address.toLowerCase()));
  assert.equal(c.vesting.length, 10, 'every allocation but private (claim list)');
  assert.equal(c.claims.length, 1);
  assert.equal(c.claims[0].address, A('private').vesting.claim.address.toLowerCase());
  assert.equal(c.claims[0].accounts, 20);
  assert.equal(OUT.network.allocations.find((a) => a.key === 'private').claim.root, A('private').vesting.claim.root);
  assert.equal(c.vesting.find((v) => v.allocation === 'treasury').beneficiary, A('treasury').timelock.address.toLowerCase(), 'registry: treasury vests into its timelock');
  assert.ok(c.governance.treasury.some((t) => t.address === A('treasury').vesting.address.toLowerCase() && t.kind === 'vesting'));
  assert.ok(!c.contracts.OysBioMultiSender, 'Multi-Send is not in the launch genesis (audit OYS-62)');
  const priv = OUT.network.allocations.find((a) => a.key === 'private');
  assert.equal(priv.address, A('private').vesting.address.toLowerCase());
  assert.equal(priv.safe, A('private').safe.toLowerCase());
  const tr = OUT.network.allocations.find((a) => a.key === 'treasury');
  assert.equal(tr.address, A('treasury').vesting.address.toLowerCase(), 'treasury address = its vesting contract');
  assert.equal(tr.timelock.address, A('treasury').timelock.address.toLowerCase());
  assert.ok(OUT.markdown.includes('free at launch') && OUT.markdown.includes('public queue'), 'manifest explains the launch part and the queue');
  const liq = OUT.network.allocations.find((a) => a.key === 'liquidity');
  assert.equal(liq.address, A('liquidity').vesting.address.toLowerCase(), 'liquidity: 40% in its Safe for the first pool, the rest in its vesting contract');
  assert.equal(liq.safe, A('liquidity').safe.toLowerCase());
  assert.ok(OUT.markdown.includes('## Governance') && OUT.markdown.includes(R.guardian.safe));
  for (const x of R.allocs) assert.ok(OUT.markdown.includes(x.safe), `manifest lists ${x.key}`);
  results.checks.push('explorer outputs');
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'launch-genesis.json'), JSON.stringify({ ...results, genesisHash: HASH, chainId: net.chainId, finishedAt: new Date().toISOString() }, null, 2) + '\n');
});
