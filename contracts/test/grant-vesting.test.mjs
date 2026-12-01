// OysBioGrantVesting: OYS for one beneficiary in equal parts on fixed dates (as OysBioVesting), revocable once by the
// grantor (what is due stays with the beneficiary, the rest goes back), beneficiary moved only with the grantor's
// confirmation. Example schedule: 12 monthly parts after Network Launch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeErrorResult, encodeDeployData, parseEventLogs } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';

const ART = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'artifacts');
const RESULTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(ART, `${n}.json`), 'utf8'));
const V = art('OysBioGrantVesting');
const RG = art('RejectingGrantor');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ZERO = '0x0000000000000000000000000000000000000000';
const gas = {};

let C;
let S; // deployer and funder
let T; // anybody
let G; // grantor
let B; // beneficiary (a wallet, so it can propose a new address)

const newAddr = () => privateKeyToAccount(generatePrivateKey()).address;
const bal = (address) => C.pub.getBalance({ address });
async function chainTime() {
  return Number((await C.pub.getBlock()).timestamp);
}
async function tick() {
  const hash = await S.sendTransaction({ to: S.account.address, value: 0n });
  await C.pub.waitForTransactionReceipt({ hash });
}
async function waitUntil(t) {
  while ((await chainTime()) < t) {
    await sleep(1000);
    await tick();
  }
}
async function deploy(name, args, value = 0n) {
  const a = art(name);
  const hash = await S.deployContract({ abi: a.abi, bytecode: a.bytecode, args, value });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', `deploy ${name}`);
  return r.contractAddress;
}
const grant = (grantor, beneficiary, times, value) => deploy('OysBioGrantVesting', [grantor, beneficiary, times.map(BigInt)], value);
const read = (address, functionName, args = []) => C.pub.readContract({ address, abi: V.abi, functionName, args });
async function send(wallet, address, functionName, args = [], abi = V.abi) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, gas: 300_000n });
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
async function failsWith(wallet, address, functionName, args = [], abi = V.abi) {
  try {
    await C.pub.simulateContract({ address, abi, functionName, args, account: wallet.account });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
async function deployError(args) {
  try {
    await C.pub.call({ account: S.account, data: encodeDeployData({ abi: V.abi, bytecode: V.bytecode, args }) });
  } catch (e) {
    return errorName(e);
  }
  return null;
}
async function transferError(to, value) {
  try {
    await C.pub.call({ account: S.account, to, value });
  } catch (e) {
    return errorName(e);
  }
  return null;
}

before(async () => {
  C = await startChain({ port: 32930, accounts: 5 });
  [S, T, G, B] = C.wallets;
  await tick();
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'grant-vesting-gas.json'), JSON.stringify(gas, null, 2) + '\n');
  if (C) await C.stop();
});

test('constructor: refuses a zero grantor or beneficiary and empty, unsorted, duplicate or too long schedules', async () => {
  const g = newAddr();
  const b = newAddr();
  assert.equal(await deployError([ZERO, b, [1n]]), 'ZeroAddress');
  assert.equal(await deployError([g, ZERO, [1n]]), 'ZeroAddress');
  assert.equal(await deployError([g, b, []]), 'BadSchedule');
  assert.equal(await deployError([g, b, [2n, 1n]]), 'BadSchedule');
  assert.equal(await deployError([g, b, [5n, 5n]]), 'BadSchedule');
  assert.equal(await deployError([g, b, Array.from({ length: 121 }, (_, i) => BigInt(i + 1))]), 'BadSchedule');
  assert.equal(await deployError([g, b, Array.from({ length: 120 }, (_, i) => BigInt(i + 1))]), null, '120 dates are allowed');
});

test('funded after deployment, it pays equal parts on the dates to the beneficiary only, never early, no dust at the end', async () => {
  const b = newAddr();
  const t = await chainTime();
  const v = await grant(G.account.address, b, [t - 100, t - 50, t + 6, t + 12], 0n);
  assert.equal(await read(v, 'grantor'), G.account.address);
  assert.equal(await read(v, 'beneficiary'), b);
  assert.equal(await read(v, 'total'), 0n);
  const value = oys(4) + 3n;
  const fund = await S.sendTransaction({ to: v, value });
  await C.pub.waitForTransactionReceipt({ hash: fund });
  assert.equal(await read(v, 'total'), value);
  assert.equal(await read(v, 'releasable'), (value * 2n) / 4n, 'two of four dates passed');

  const r1 = await send(T, v, 'release');
  assert.equal(r1.status, 'success', 'anyone may call release');
  gas.release = Number(r1.gasUsed);
  const ev = parseEventLogs({ abi: V.abi, logs: r1.logs, eventName: 'Released' })[0];
  assert.equal(ev.args.beneficiary, b);
  assert.equal(await bal(b), (value * 2n) / 4n);
  assert.equal(await failsWith(T, v, 'release'), 'NothingToRelease');

  await waitUntil(t + 13);
  await send(T, v, 'release');
  assert.equal(await bal(b), value, 'everything, no dust');
  assert.equal(await bal(v), 0n);
  assert.equal(await read(v, 'released'), value);
});

test('revoke before the first date: everything goes back to the grantor, the beneficiary gets nothing, transfers are refused', async () => {
  const b = newAddr();
  const t = await chainTime();
  const v = await grant(G.account.address, b, [t + 100000, t + 200000], oys(90000));
  assert.equal(await failsWith(T, v, 'revoke'), 'NotGrantor');
  assert.equal(await failsWith(B, v, 'revoke'), 'NotGrantor');
  const before = await bal(G.account.address);
  const r = await send(G, v, 'revoke');
  assert.equal(r.status, 'success');
  gas.revoke = Number(r.gasUsed);
  const ev = parseEventLogs({ abi: V.abi, logs: r.logs, eventName: 'Revoked' })[0];
  assert.equal(ev.args.keptForBeneficiary, 0n);
  assert.equal(ev.args.returnedToGrantor, oys(90000));
  const fee = r.gasUsed * r.effectiveGasPrice;
  assert.equal(await bal(G.account.address), before + oys(90000) - fee, 'all of it back to the grantor');
  assert.equal(await bal(v), 0n);
  assert.equal(await read(v, 'revoked'), true);
  assert.equal(await read(v, 'total'), 0n);
  assert.equal(await read(v, 'vestedAmount', [BigInt(t + 300000)]), 0n, 'later dates no longer count');
  assert.equal(await failsWith(T, v, 'release'), 'NothingToRelease');
  assert.equal(await failsWith(G, v, 'revoke'), 'AlreadyRevoked');
  assert.equal(await transferError(v, oys(1)), 'AlreadyRevoked', 'plain transfers are refused after revoke');
});

test('revoke midway: what is due stays claimable by the beneficiary, only the rest goes back', async () => {
  const b = newAddr();
  const t = await chainTime();
  const value = oys(90000);
  const times = [t - 300, t + 5, t + 10, ...Array.from({ length: 9 }, (_, i) => t + 100000 + i)];
  const v = await grant(G.account.address, b, times, value);
  await send(T, v, 'release');
  assert.equal(await bal(b), oys(7500), 'first part released before the revoke');
  await waitUntil(t + 11);
  const before = await bal(G.account.address);
  const r = await send(G, v, 'revoke');
  const ev = parseEventLogs({ abi: V.abi, logs: r.logs, eventName: 'Revoked' })[0];
  assert.equal(ev.args.keptForBeneficiary, oys(22500), 'three of twelve parts were due');
  assert.equal(ev.args.returnedToGrantor, oys(67500));
  assert.equal(await bal(G.account.address), before + oys(67500) - r.gasUsed * r.effectiveGasPrice);
  assert.equal(await bal(v), oys(15000), 'the two due parts not yet released stay in the contract');
  assert.equal(await read(v, 'releasable'), oys(15000));
  await send(T, v, 'release');
  assert.equal(await bal(b), oys(22500), 'the beneficiary still gets every part that was due');
  assert.equal(await bal(v), 0n);
  assert.equal(await failsWith(T, v, 'release'), 'NothingToRelease');
});

test('the grantor cannot take a part that is already due, even when nobody released it yet', async () => {
  const b = newAddr();
  const t = await chainTime();
  const v = await grant(G.account.address, b, [t - 10, t + 100000], oys(10));
  await tick();
  const r = await send(G, v, 'revoke');
  const ev = parseEventLogs({ abi: V.abi, logs: r.logs, eventName: 'Revoked' })[0];
  assert.equal(ev.args.keptForBeneficiary, oys(5));
  assert.equal(ev.args.returnedToGrantor, oys(5));
  await send(T, v, 'release');
  assert.equal(await bal(b), oys(5));
});

test('a grantor that refuses OYS cannot revoke; the grant stays as it was', async () => {
  const b = newAddr();
  const t = await chainTime();
  const rg = await deploy('RejectingGrantor', []);
  const v = await grant(rg, b, [t + 100000], oys(3));
  assert.equal(await failsWith(T, rg, 'revokeOn', [v], RG.abi), 'TransferFailed');
  const r = await send(T, rg, 'revokeOn', [v], RG.abi);
  assert.equal(r.status, 'reverted');
  assert.equal(await read(v, 'revoked'), false);
  assert.equal(await bal(v), oys(3));
  await send(T, rg, 'setAccept', [true], RG.abi);
  assert.equal((await send(T, rg, 'revokeOn', [v], RG.abi)).status, 'success');
  assert.equal(await bal(rg), oys(3));
});

test('a beneficiary that calls release() again or refuses OYS gets nothing; the coins stay', async () => {
  const t = await chainTime();
  for (const mock of ['VestingReentrant', 'RejectingRecipient']) {
    const bad = await deploy(mock, []);
    const v = await grant(G.account.address, bad, [t - 10], oys(1));
    await tick();
    assert.equal(await failsWith(T, v, 'release'), 'TransferFailed', mock);
    assert.equal((await send(T, v, 'release')).status, 'reverted', mock);
    assert.equal(await bal(v), oys(1), `${mock}: coins stay in the contract`);
    assert.equal(await read(v, 'released'), 0n);
  }
});

test('new beneficiary: only the beneficiary proposes, only the grantor confirms that exact address; zero cancels', async () => {
  const t = await chainTime();
  const v = await grant(G.account.address, B.account.address, [t - 10, t + 100000], oys(2));
  const next = newAddr();
  assert.equal(await failsWith(T, v, 'proposeBeneficiary', [next]), 'NotBeneficiary');
  assert.equal(await failsWith(G, v, 'proposeBeneficiary', [next]), 'NotBeneficiary', 'the grantor cannot propose');
  assert.equal(await failsWith(G, v, 'confirmBeneficiary', [next]), 'WrongPendingBeneficiary', 'nothing proposed yet');
  await send(B, v, 'proposeBeneficiary', [next]);
  assert.equal(await read(v, 'pendingBeneficiary'), next);
  assert.equal(await failsWith(B, v, 'confirmBeneficiary', [next]), 'NotGrantor', 'the beneficiary cannot confirm itself');
  assert.equal(await failsWith(G, v, 'confirmBeneficiary', [newAddr()]), 'WrongPendingBeneficiary');
  assert.equal(await failsWith(G, v, 'confirmBeneficiary', [ZERO]), 'WrongPendingBeneficiary');
  await send(B, v, 'proposeBeneficiary', [ZERO]);
  assert.equal(await read(v, 'pendingBeneficiary'), ZERO, 'zero cancels');
  assert.equal(await failsWith(G, v, 'confirmBeneficiary', [next]), 'WrongPendingBeneficiary', 'a cancelled proposal cannot be confirmed');
  await send(B, v, 'proposeBeneficiary', [next]);
  const r = await send(G, v, 'confirmBeneficiary', [next]);
  const ev = parseEventLogs({ abi: V.abi, logs: r.logs, eventName: 'BeneficiaryChanged' })[0];
  assert.equal(ev.args.previous, B.account.address);
  assert.equal(ev.args.current, next);
  assert.equal(await read(v, 'beneficiary'), next);
  assert.equal(await read(v, 'pendingBeneficiary'), ZERO);
  const before = await bal(B.account.address);
  await send(T, v, 'release');
  assert.equal(await bal(next), oys(1), 'releases now go to the new address');
  assert.equal(await bal(B.account.address), before, 'and not to the old one');
});

test('recoverExcess: only after revoke, only OYS beyond what the beneficiary can still claim, always to the grantor', async () => {
  const b = newAddr();
  const t = await chainTime();
  const v = await grant(G.account.address, b, [t - 10, t + 100000], oys(4));
  assert.equal(await failsWith(T, v, 'recoverExcess'), 'NotRevoked');
  await send(G, v, 'revoke');
  assert.equal(await bal(v), oys(2), 'half was due and stays');
  assert.equal(await failsWith(T, v, 'recoverExcess'), 'NothingToRecover');
  await deploy('ForceSend', [v], oys(3));
  assert.equal(await bal(v), oys(5), 'forced in despite the refusing receive');
  assert.equal(await read(v, 'releasable'), oys(2), 'forced OYS does not raise what the beneficiary gets');
  const before = await bal(G.account.address);
  const r = await send(T, v, 'recoverExcess');
  const ev = parseEventLogs({ abi: V.abi, logs: r.logs, eventName: 'ExcessRecovered' })[0];
  assert.equal(ev.args.amount, oys(3));
  assert.equal(await bal(G.account.address), before + oys(3), 'paid to the grantor, whoever calls');
  await send(T, v, 'release');
  assert.equal(await bal(b), oys(2));
  assert.equal(await bal(v), 0n);
});

test('OYS sent before revoke joins the grant and follows the same dates', async () => {
  const b = newAddr();
  const t = await chainTime();
  const v = await grant(G.account.address, b, [t - 10, t + 100000], oys(2));
  await tick();
  await send(T, v, 'release');
  assert.equal(await bal(b), oys(1));
  const hash = await S.sendTransaction({ to: v, value: oys(2) });
  await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(await read(v, 'total'), oys(4));
  assert.equal(await read(v, 'releasable'), oys(1), 'half of the new total minus what was released');
});

test('the function list is exactly the reviewed one: no owner, no pause, no date or amount change', async () => {
  const fns = V.abi.filter((x) => x.type === 'function').map((x) => x.name).sort();
  assert.deepEqual(fns, [
    'MAX_RELEASES', 'beneficiary', 'confirmBeneficiary', 'grantor', 'pendingBeneficiary', 'proposeBeneficiary', 'recoverExcess',
    'release', 'releasable', 'releaseCount', 'releaseTimes', 'releasesDue', 'released', 'revoke', 'revoked', 'revokedTotal',
    'total', 'vestedAmount',
  ].sort());
  assert.equal(V.compiler.settings.evmVersion, 'paris');
});
