import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeAbiParameters, encodeDeployData, hexToBigInt, keccak256, parseEventLogs, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';

const ART = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');
const RESULTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const V = art('OysBioVesting');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gas = {};

let C;
let S;
let T;

const newAddr = () => privateKeyToAccount(generatePrivateKey()).address;
async function chainTime() {
  return Number((await C.pub.getBlock()).timestamp);
}
async function tick() {
  const hash = await S.sendTransaction({ to: S.account.address, value: 0n });
  await C.pub.waitForTransactionReceipt({ hash });
}
async function deploy(name, args, value = 0n) {
  const a = art(name);
  const hash = await S.deployContract({ abi: a.abi, bytecode: a.bytecode, args, value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', `deploy ${name}`);
  return r.contractAddress;
}
const read = (address, functionName, args = []) => C.pub.readContract({ address, abi: V.abi, functionName, args });
async function release(address, wallet = T) {
  const hash = await wallet.writeContract({ address, abi: V.abi, functionName: 'release', gas: 200_000n });
  return C.pub.waitForTransactionReceipt({ hash });
}
function errorName(e) {
  for (let x = e; x; x = x.cause) {
    const d = typeof x.data === 'string' ? x.data : x.data && typeof x.data.data === 'string' ? x.data.data : null;
    if (d && d.startsWith('0x') && d.length >= 10) {
      try {
        return decodeErrorResult({ abi: V.abi, data: d }).errorName;
      } catch {
        return d.slice(0, 10);
      }
    }
    if (x.data && x.data.errorName) return x.data.errorName;
  }
  return 'unknown: ' + (e.shortMessage || e.message);
}
async function deployError(args) {
  try {
    await C.pub.call({ account: S.account, data: encodeDeployData({ abi: V.abi, bytecode: V.bytecode, args }) });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
async function releaseError(address) {
  try {
    await C.pub.simulateContract({ address, abi: V.abi, functionName: 'release', account: T.account });
  } catch (e) {
    return errorName(e);
  }
  return null;
}

before(async () => {
  C = await startChain({ port: 32788, accounts: 3 });
  [S, T] = C.wallets;
  await tick();
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'vesting-gas.json'), JSON.stringify(gas, null, 2) + '\n');
  if (C) await C.stop();
});

test('constructor: refuses a zero beneficiary and empty, unsorted, duplicate or too long schedules', async () => {
  const b = newAddr();
  assert.equal(await deployError(['0x0000000000000000000000000000000000000000', [1n]]), 'ZeroBeneficiary');
  assert.equal(await deployError([b, []]), 'BadSchedule');
  assert.equal(await deployError([b, [2n, 1n]]), 'BadSchedule');
  assert.equal(await deployError([b, [5n, 5n]]), 'BadSchedule');
  assert.equal(await deployError([b, Array.from({ length: 121 }, (_, i) => BigInt(i + 1))]), 'BadSchedule');
  assert.equal(await deployError([b, Array.from({ length: 120 }, (_, i) => BigInt(i + 1))]), null, '120 dates are allowed');
});

test('releases equal parts on the dates, to the beneficiary only, never early; the last date releases everything', async () => {
  const B = newAddr();
  const t = await chainTime();
  const times = [t - 100, t - 50, t + 6, t + 12].map(BigInt);
  const value = oys(4) + 3n;
  const v = await deploy('OysBioVesting', [B, times], value);
  assert.equal(await read(v, 'beneficiary'), B);
  assert.deepEqual(await read(v, 'releaseTimes'), times);
  assert.equal(await read(v, 'total'), value);
  await tick();
  assert.equal(await read(v, 'releasable'), (value * 2n) / 4n, 'two of four dates passed');

  const r1 = await release(v);
  assert.equal(r1.status, 'success');
  gas.releaseFirst = Number(r1.gasUsed);
  const ev = parseEventLogs({ abi: V.abi, logs: r1.logs, eventName: 'Released' })[0];
  assert.equal(ev.args.beneficiary, B);
  assert.equal(ev.args.amount, (value * 2n) / 4n);
  assert.equal(await C.pub.getBalance({ address: B }), (value * 2n) / 4n);
  assert.equal(await releaseError(v), 'NothingToRelease', 'nothing more before the third date');

  while ((await chainTime()) < t + 7) {
    await sleep(1000);
    await tick();
  }
  await release(v);
  assert.equal(await C.pub.getBalance({ address: B }), (value * 3n) / 4n);

  while ((await chainTime()) < t + 13) {
    await sleep(1000);
    await tick();
  }
  const r3 = await release(v);
  gas.releaseLast = Number(r3.gasUsed);
  assert.equal(await C.pub.getBalance({ address: B }), value, 'everything, no dust');
  assert.equal(await C.pub.getBalance({ address: v }), 0n);
  assert.equal(await read(v, 'released'), value);
  assert.equal(await releaseError(v), 'NothingToRelease');
});

test('coins sent later follow the same schedule', async () => {
  const B = newAddr();
  const t = await chainTime();
  const v = await deploy('OysBioVesting', [B, [BigInt(t - 10), BigInt(t + 100000)]], oys(2));
  await tick();
  await release(v);
  assert.equal(await C.pub.getBalance({ address: B }), oys(1));
  const hash = await S.sendTransaction({ to: v, value: oys(2) });
  await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(await read(v, 'total'), oys(4));
  assert.equal(await read(v, 'releasable'), oys(1), 'half of the new total minus what was released');
  await release(v);
  assert.equal(await C.pub.getBalance({ address: B }), oys(2));
});

test('a beneficiary that calls release() again or refuses OYS gets nothing; the coins stay locked', async () => {
  const t = await chainTime();
  for (const mock of ['VestingReentrant', 'RejectingRecipient']) {
    const bad = await deploy(mock, []);
    const v = await deploy('OysBioVesting', [bad, [BigInt(t - 10)]], oys(1));
    await tick();
    assert.equal(await releaseError(v), 'TransferFailed', mock);
    const r = await release(v);
    assert.equal(r.status, 'reverted', mock);
    assert.equal(await C.pub.getBalance({ address: v }), oys(1), `${mock}: coins stay in the contract`);
    assert.equal(await read(v, 'released'), 0n);
  }
});

test('no admin: only vesting functions; storage layout used by the genesis tool (slots 0, 1, 2)', async () => {
  const fns = V.abi.filter((x) => x.type === 'function').map((x) => x.name).sort();
  assert.deepEqual(fns, ['MAX_RELEASES', 'beneficiary', 'release', 'releasable', 'releaseCount', 'releaseTimes', 'releasesDue', 'released', 'total', 'vestedAmount'].sort());
  const B = newAddr();
  const times = [1000n, 2000n, 3000n];
  const v = await deploy('OysBioVesting', [B, times], oys(3));
  const slot = (n) => C.pub.getStorageAt({ address: v, slot: toHex(n, { size: 32 }) });
  assert.equal(BigInt(await slot(0n)), BigInt(B), 'slot 0: beneficiary');
  assert.equal(BigInt(await slot(1n)), 0n, 'slot 1: released');
  assert.equal(BigInt(await slot(2n)), 3n, 'slot 2: number of dates');
  const base = hexToBigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }], [2n])));
  for (let i = 0; i < times.length; i++) assert.equal(BigInt(await slot(base + BigInt(i))), times[i], `date ${i}`);
});

test('gas: release() with 18, 48 and 120 dates stays small (binary search over the dates)', async () => {
  const t = await chainTime();
  for (const n of [18, 48, 120]) {
    const times = Array.from({ length: n }, (_, i) => BigInt(t - 100000 + i));
    const v = await deploy('OysBioVesting', [newAddr(), times], oys(n));
    await tick();
    const r = await release(v);
    assert.equal(r.status, 'success');
    gas[`release${n}Dates`] = Number(r.gasUsed);
    assert.ok(r.gasUsed < 120_000n, `${n} dates: ${r.gasUsed} gas`);
  }
});
