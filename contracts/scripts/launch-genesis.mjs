#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  encodeAbiParameters, encodeFunctionData, encodePacked, getAddress, getContractAddress, hexToBigInt, isAddress,
  keccak256, pad, parseEther, formatEther, stringToHex, toHex,
} from 'viem';
import { buildClaimTree, readClaimList } from './claim-tree.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VENDOR = path.join(ROOT, 'contracts', 'vendor', 'safe-1.4.1');
const ART = path.join(ROOT, 'contracts', 'artifacts');
const ZERO = '0x0000000000000000000000000000000000000000';
const SENTINEL = '0x0000000000000000000000000000000000000001';
const FALLBACK_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';

export class PlanError extends Error {}
const fail = (m) => {
  throw new PlanError(m);
};
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const slotHex = (n) => pad(toHex(n), { size: 32 });
const word = (v) => pad(typeof v === 'string' ? v : toHex(v), { size: 32 });
const mapSlot = (key, slot) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [key, BigInt(slot)]));
export const ROLE = {
  DEFAULT_ADMIN: '0x' + '0'.repeat(64),
  PROPOSER: keccak256(stringToHex('PROPOSER_ROLE')),
  EXECUTOR: keccak256(stringToHex('EXECUTOR_ROLE')),
  CANCELLER: keccak256(stringToHex('CANCELLER_ROLE')),
};
export const roleSlot = (role, account) => {
  const base = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [role, 0n]));
  return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [account, base]));
};
export const GOVERNANCE_DELAY_HOURS = 48;
export const CLAIM_SWEEP_YEARS = 2;

export function loadSafe() {
  const prov = readJson(path.join(VENDOR, 'PROVENANCE.json'));
  const c = (name) => ({ ...readJson(path.join(VENDOR, `${name}.json`)), canonical: prov.contracts[name] && prov.contracts[name].canonicalEthereum, codeHash: prov.contracts[name] && prov.contracts[name].runtimeCodeHash });
  const safe = { SafeL2: c('SafeL2'), SafeProxyFactory: c('SafeProxyFactory'), CompatibilityFallbackHandler: c('CompatibilityFallbackHandler'), MultiSendCallOnly: c('MultiSendCallOnly'), SafeProxy: c('SafeProxy'), compiler: prov.compiler.version };
  for (const k of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly']) {
    if (keccak256(safe[k].deployedBytecode) !== safe[k].codeHash) fail(`${k}: vendored code does not match PROVENANCE.json`);
    safe[k].canonical = getAddress(safe[k].canonical);
  }
  return safe;
}

export function addMonthsUTC(date, months) {
  const d = new Date(date);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const target = new Date(Date.UTC(y, m, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
}

export function localKeyAddresses(root = ROOT) {
  const out = new Map();
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.startsWith('UTC--')) {
        try {
          const a = JSON.parse(fs.readFileSync(p, 'utf8')).address;
          if (a) out.set(getAddress('0x' + String(a).replace(/^0x/, '')), path.relative(root, p));
        } catch {
        }
      }
    }
  };
  walk(path.join(root, 'keys'));
  const chainDir = path.join(root, 'chain');
  if (fs.existsSync(chainDir)) {
    for (const n of fs.readdirSync(chainDir)) {
      const f = path.join(chainDir, n, 'network.json');
      if (!fs.existsSync(f)) continue;
      for (const a of readJson(f).allocations || []) if (isAddress(a.address || '')) out.set(getAddress(a.address), `chain/${n}/network.json (DEV allocation "${a.key}")`);
    }
  }
  return out;
}

function checkAddress(a, what) {
  if (!isAddress(String(a || ''), { strict: false }) || /^0x0{40}$/i.test(a)) fail(`${what}: "${a}" is not a filled-in address`);
  const c = getAddress(a);
  if (a !== c && a !== a.toLowerCase()) fail(`${what}: ${a} has a wrong checksum (did you mistype it? ${c})`);
  return c;
}

function genesisSafe(safe, chainId, key, owners, threshold, fallbackHandler) {
  const initializer = encodeFunctionData({ abi: safe.SafeL2.abi, functionName: 'setup', args: [owners, BigInt(threshold), ZERO, '0x', fallbackHandler, ZERO, 0n, ZERO] });
  const saltNonce = hexToBigInt(keccak256(stringToHex(`oysbio-genesis:${chainId}:${key}`)));
  const salt = keccak256(encodePacked(['bytes32', 'uint256'], [keccak256(initializer), saltNonce]));
  const deploymentData = encodePacked(['bytes', 'uint256'], [safe.SafeProxy.bytecode, hexToBigInt(safe.SafeL2.canonical)]);
  const address = getContractAddress({ opcode: 'CREATE2', from: safe.SafeProxyFactory.canonical, salt, bytecode: deploymentData });
  return { initializer, saltNonce, address };
}

export function buildLaunch({ net, plan, genesisTime = Math.floor(Date.now() / 1000), forbidden = localKeyAddresses() }) {
  const safe = loadSafe();
  const vestingArt = readJson(path.join(ART, 'OysBioVesting.json'));
  if (vestingArt.compiler.settings.evmVersion !== 'paris') fail('OysBioVesting must be compiled for paris (run npm run build in contracts/)');
  const claimArt = readJson(path.join(ART, 'OysBioClaim.json'));
  if (claimArt.compiler.settings.evmVersion !== 'paris') fail('OysBioClaim must be compiled for paris (run npm run build in contracts/)');
  const timelockArt = readJson(path.join(ART, 'OysBioTimelock.json'));
  if (timelockArt.compiler.settings.evmVersion !== 'paris') fail('OysBioTimelock must be compiled for paris (run npm run build in contracts/)');
  const chainId = net.chainId;
  if (!Number.isInteger(chainId) || chainId <= 0) fail('network.json: chainId');
  const launch = new Date(plan.launchDate || '');
  if (Number.isNaN(launch.getTime()) || !/Z$|[+-]\d\d:\d\d$/.test(String(plan.launchDate))) fail('launch.json: launchDate must be an ISO date with time zone, e.g. 2027-06-01T00:00:00Z');
  const warnings = [];
  const refuseLocal = (a, what) => {
    if (forbidden.has(a)) fail(`${what} ${a} is a key held on this PC (${forbidden.get(a)}): the launch genesis must not contain DEV or work-PC keys (audit OYS-01)`);
  };

  const validators = (plan.validators || []).map((v, i) => checkAddress(v, `validators[${i}]`));
  if (!validators.length) fail('launch.json: validators is empty');
  if (new Set(validators).size !== validators.length) fail('launch.json: a validator is listed twice');
  validators.forEach((v) => refuseLocal(v, 'validator'));
  if (validators.length < 4) warnings.push(`${validators.length} validators: one faulty validator can split Safe finality with fewer than 4 (audit OYS-52). Plan for 4 at independent operators.`);

  const fallbackHandler = safe.CompatibilityFallbackHandler.canonical;
  const total = parseEther(String(net.totalSupply));
  const allocs = [];
  let percentSum = 0;
  for (const a of net.allocations) {
    const p = (plan.allocations || {})[a.key];
    if (!p) fail(`launch.json: allocations.${a.key} is missing`);
    if (!Number.isInteger(a.percent) || a.percent <= 0) fail(`network.json: percent of ${a.key}`);
    percentSum += a.percent;
    const s = p.safe || {};
    const owners = (s.owners || []).map((o, i) => checkAddress(o, `allocations.${a.key}.safe.owners[${i}]`));
    if (owners.length < 2) fail(`allocations.${a.key}: a Safe needs at least 2 owners`);
    if (new Set(owners).size !== owners.length) fail(`allocations.${a.key}: an owner is listed twice`);
    owners.forEach((o) => refuseLocal(o, `allocations.${a.key} owner`));
    const threshold = s.threshold;
    if (!Number.isInteger(threshold) || threshold < 2 || threshold > owners.length) fail(`allocations.${a.key}: threshold must be 2..${owners.length}`);
    const { initializer, saltNonce, address: safeAddress } = genesisSafe(safe, chainId, a.key, owners, threshold, fallbackHandler);
    const raw = BigInt(net.totalSupply) * BigInt(a.percent);
    if (raw % 100n) fail(`allocation ${a.key} is not a whole number of OYS`);
    const amount = (raw / 100n) * 10n ** 18n;
    let timelock = null;
    if (p.timelock) timelock = { address: getAddress('0x' + keccak256(stringToHex(`oysbio-timelock:${chainId}:${a.key}`)).slice(-40)) };
    let vesting = null;
    if (p.vesting) {
      const [from, to] = p.vesting.months || [];
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from + 1 > 120) fail(`allocations.${a.key}.vesting.months must be [first, last] month after launch, e.g. [4, 15]`);
      const offsetDays = p.vesting.offsetDays == null ? 0 : p.vesting.offsetDays;
      if (!Number.isInteger(offsetDays) || offsetDays < 0 || offsetDays > 27) fail(`allocations.${a.key}.vesting.offsetDays must be a whole number of days 0..27`);
      const atLaunchPercent = p.vesting.atLaunchPercent == null ? 0 : p.vesting.atLaunchPercent;
      if (!Number.isInteger(atLaunchPercent) || atLaunchPercent < 0 || atLaunchPercent > 50) fail(`allocations.${a.key}.vesting.atLaunchPercent must be a whole number 0..50 (the part free at launch)`);
      const claimMode = !!p.claim;
      const atLaunch = claimMode ? 0n : (amount * BigInt(atLaunchPercent)) / 100n;
      const locked = amount - atLaunch;
      const dates = [];
      for (let m = from; m <= to; m++) dates.push(new Date(addMonthsUTC(launch, m).getTime() + offsetDays * 86400000));
      const address = getAddress('0x' + keccak256(stringToHex(`oysbio-vesting:${chainId}:${a.key}`)).slice(-40));
      vesting = {
        address, months: [from, to], offsetDays, atLaunchPercent, atLaunch, amount: locked, beneficiary: timelock ? timelock.address : safeAddress,
        dates, times: dates.map((d) => BigInt(Math.floor(d.getTime() / 1000))), perRelease: locked / BigInt(dates.length),
      };
      if (claimMode) {
        if (timelock) fail(`allocations.${a.key}: a claim list pays buyers directly; it cannot also go through a timelock`);
        let entries;
        try {
          entries = p.claim.entries || readClaimList(path.resolve(ROOT, String(p.claim.list || '')));
        } catch (e) {
          fail(`allocations.${a.key}.claim: ${e.message}`);
        }
        let tree;
        try {
          tree = buildClaimTree(entries);
        } catch (e) {
          fail(`allocations.${a.key}.claim: ${e.message}`);
        }
        if (tree.total !== amount) fail(`allocations.${a.key}.claim: the list adds up to ${formatEther(tree.total)} OYS, the allocation is ${formatEther(amount)} OYS`);
        for (const acct of Object.keys(tree.claims)) refuseLocal(getAddress(acct), `allocations.${a.key}.claim account`);
        const sweepAfter = vesting.times.at(-1) + BigInt(CLAIM_SWEEP_YEARS * 365 * 86400);
        vesting.claim = {
          address: getAddress('0x' + keccak256(stringToHex(`oysbio-claim:${chainId}:${a.key}`)).slice(-40)),
          root: tree.root, count: tree.count, tree, startTime: BigInt(Math.floor(launch.getTime() / 1000)), sweepAfter, sweepTo: safeAddress,
        };
        vesting.address = vesting.claim.address;
      }
    }
    if (a.schedule) {
      const want = a.schedule.months ? `months ${a.schedule.months.join('-')}, ${a.schedule.atLaunchPercent || 0}% at launch, +${a.schedule.offsetDays || 0} days` : 'free at launch';
      const got = vesting ? `months ${vesting.months.join('-')}, ${vesting.atLaunchPercent}% at launch, +${vesting.offsetDays} days` : 'free at launch';
      if (want !== got) warnings.push(`${a.key}: launch.json gives ${got}, network.json plans ${want}. Update one of them so the published schedule matches the genesis.`);
    }
    allocs.push({ key: a.key, label: a.label, percent: a.percent, amount, owners, threshold, saltNonce, initializer, safe: safeAddress, vesting, timelock });
  }
  if (percentSum !== 100) fail(`network.json: allocations add up to ${percentSum}%, not 100%`);

  const gov = plan.governance || {};
  const timelocked = allocs.filter((x) => x.timelock);
  let guardian = null;
  let delaySeconds = 0;
  if (timelocked.length) {
    const hours = gov.timelockDelayHours == null ? GOVERNANCE_DELAY_HOURS : gov.timelockDelayHours;
    if (!Number.isInteger(hours) || hours < 24 || hours > 30 * 24) fail('governance.timelockDelayHours must be a whole number of hours between 24 and 720 (company decision: 48)');
    if (hours !== GOVERNANCE_DELAY_HOURS) warnings.push(`Timelock delay ${hours} h differs from the company decision of ${GOVERNANCE_DELAY_HOURS} h (audit revision 7.1).`);
    delaySeconds = hours * 3600;
    const g = gov.guardian || {};
    const gOwners = (g.owners || []).map((o, i) => checkAddress(o, `governance.guardian.owners[${i}]`));
    if (gOwners.length < 2) fail('governance.guardian: the guardian Safe needs at least 2 owners (cancel and pause must not depend on one person)');
    if (new Set(gOwners).size !== gOwners.length) fail('governance.guardian: an owner is listed twice');
    gOwners.forEach((o) => refuseLocal(o, 'governance.guardian owner'));
    if (!Number.isInteger(g.threshold) || g.threshold < 1 || g.threshold > gOwners.length) fail(`governance.guardian: threshold must be 1..${gOwners.length}`);
    if (g.threshold === 1) warnings.push('Guardian Safe threshold 1: any single guardian owner can cancel queued operations and pause contracts (no funds can move, but one key can block governance until it is replaced).');
    const gs = genesisSafe(safe, chainId, 'guardian', gOwners, g.threshold, fallbackHandler);
    if (allocs.some((x) => x.safe === gs.address)) fail('governance.guardian: the guardian Safe must differ from the allocation Safes');
    guardian = { owners: gOwners, threshold: g.threshold, ...gs, safe: gs.address };
    for (const x of timelocked) x.timelock.delaySeconds = delaySeconds;
  } else if (gov.guardian) {
    fail('governance.guardian is set but no allocation is timelocked (set "timelock": true on Treasury and Ecosystem)');
  }

  const gf = plan.gasFunding || {};
  const gasAmount = parseEther(String(gf.amount == null ? '1' : gf.amount));
  const gasFrom = gf.from || 'treasury';
  const fromAlloc = allocs.find((x) => x.key === gasFrom);
  if (!fromAlloc) fail(`gasFunding.from: no allocation "${gasFrom}"`);
  const gasOwners = [...new Set([...allocs.flatMap((x) => x.owners), ...(guardian ? guardian.owners : [])])];
  const gasTotal = gasAmount * BigInt(gasOwners.length);
  // Gas comes from an allocation's Safe: one without vesting, or the part free at launch of one
  // with vesting (not a timelock, not a claim list).
  if (fromAlloc.vesting && (fromAlloc.timelock || fromAlloc.vesting.claim || fromAlloc.vesting.atLaunch < gasTotal)) {
    fail('gasFunding.from must be an allocation without vesting, or one whose part free at launch (held by its Safe) covers the gas');
  }
  if (gasTotal * 1000n > fromAlloc.amount) fail('gasFunding: more than 0.1% of the allocation');

  const alloc = {};
  const put = (addr, entry) => {
    const k = addr.toLowerCase().slice(2);
    if (alloc[k]) fail(`address used twice in genesis: ${addr}`);
    alloc[k] = entry;
  };
  put(safe.SafeL2.canonical, { code: safe.SafeL2.deployedBytecode, storage: { [slotHex(4n)]: word(1n) }, balance: '0' });
  for (const k of ['SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly']) put(safe[k].canonical, { code: safe[k].deployedBytecode, balance: '0' });
  const vestingBase = hexToBigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }], [2n])));
  const claimBase = hexToBigInt(keccak256(encodeAbiParameters([{ type: 'uint256' }], [8n])));
  const safeStorage = (owners, threshold) => {
    const storage = { [slotHex(0n)]: word(safe.SafeL2.canonical), [mapSlot(SENTINEL, 1)]: word(SENTINEL) };
    let cur = SENTINEL;
    for (const o of owners) {
      storage[mapSlot(cur, 2)] = word(o);
      cur = o;
    }
    storage[mapSlot(cur, 2)] = word(SENTINEL);
    storage[slotHex(3n)] = word(BigInt(owners.length));
    storage[slotHex(4n)] = word(BigInt(threshold));
    storage[FALLBACK_SLOT] = word(fallbackHandler);
    return storage;
  };
  if (guardian) put(guardian.safe, { code: safe.SafeProxy.deployedBytecode, storage: safeStorage(guardian.owners, guardian.threshold), balance: '0' });
  for (const x of allocs) {
    let held = x.amount;
    if (x === fromAlloc) held -= gasTotal;
    const free = x.vesting ? x.vesting.atLaunch - (x === fromAlloc ? gasTotal : 0n) : held;
    x.safeBalance = x.timelock ? 0n : free;
    put(x.safe, { code: safe.SafeProxy.deployedBytecode, storage: safeStorage(x.owners, x.threshold), balance: x.safeBalance.toString() });
    if (x.timelock) {
      const ts = {
        [roleSlot(ROLE.DEFAULT_ADMIN, x.timelock.address)]: word(1n),
        [roleSlot(ROLE.PROPOSER, x.safe)]: word(1n),
        [roleSlot(ROLE.CANCELLER, x.safe)]: word(1n),
        [roleSlot(ROLE.CANCELLER, guardian.safe)]: word(1n),
        [roleSlot(ROLE.EXECUTOR, ZERO)]: word(1n),
        [slotHex(2n)]: word(BigInt(x.timelock.delaySeconds)),
      };
      x.timelock.balance = free;
      put(x.timelock.address, { code: timelockArt.deployedBytecode, storage: ts, balance: free.toString() });
    }
    if (x.vesting && x.vesting.claim) {
      const c = x.vesting.claim;
      const cs = {
        [slotHex(0n)]: word(c.root), [slotHex(1n)]: word(c.startTime), [slotHex(2n)]: word(BigInt(x.vesting.atLaunchPercent)),
        [slotHex(3n)]: word(c.sweepAfter), [slotHex(4n)]: word(c.sweepTo), [slotHex(8n)]: word(BigInt(x.vesting.times.length)),
      };
      x.vesting.times.forEach((t, i) => (cs[slotHex(claimBase + BigInt(i))] = word(t)));
      put(c.address, { code: claimArt.deployedBytecode, storage: cs, balance: x.vesting.amount.toString() });
    } else if (x.vesting) {
      const vs = { [slotHex(0n)]: word(x.vesting.beneficiary), [slotHex(2n)]: word(BigInt(x.vesting.times.length)) };
      x.vesting.times.forEach((t, i) => (vs[slotHex(vestingBase + BigInt(i))] = word(t)));
      put(x.vesting.address, { code: vestingArt.deployedBytecode, storage: vs, balance: x.vesting.amount.toString() });
    }
  }
  for (const o of gasOwners) {
    if (alloc[o.toLowerCase().slice(2)]) fail(`owner ${o} collides with a contract address`);
    put(o, { balance: gasAmount.toString() });
  }
  const sum = Object.values(alloc).reduce((s, e) => s + BigInt(e.balance), 0n);
  if (sum !== total) fail(`genesis holds ${formatEther(sum)} OYS, expected ${net.totalSupply}`);

  const clique = { period: net.blockPeriodSeconds, epoch: net.epoch || 30000 };
  if (net.fallbackDelaySeconds) clique.fallbackDelay = net.fallbackDelaySeconds;
  const sorted = [...validators].map((v) => v.toLowerCase().slice(2)).sort();
  const genesis = {
    config: {
      chainId, homesteadBlock: 0, eip150Block: 0, eip155Block: 0, eip158Block: 0, byzantiumBlock: 0, constantinopleBlock: 0,
      petersburgBlock: 0, istanbulBlock: 0, muirGlacierBlock: 0, berlinBlock: 0, londonBlock: 0, arrowGlacierBlock: 0, grayGlacierBlock: 0,
      clique,
    },
    nonce: '0x0',
    timestamp: toHex(genesisTime),
    extraData: '0x' + '0'.repeat(64) + sorted.join('') + '0'.repeat(130),
    gasLimit: toHex(Number(net.gasLimit)),
    difficulty: '0x1',
    mixHash: '0x' + '0'.repeat(64),
    coinbase: ZERO,
    alloc,
  };
  return { genesis, allocs, validators, safe, vestingArt, claimArt, timelockArt, guardian, delaySeconds, gasOwners, gasAmount, gasFrom, gasTotal, fallbackHandler, launch, warnings, chainId, total };
}

export function outputs(net, r, genesisHash) {
  const network = JSON.parse(JSON.stringify(net));
  network.launchDate = r.launch.toISOString();
  for (const a of network.allocations) {
    const x = r.allocs.find((y) => y.key === a.key);
    a.address = (x.vesting ? x.vesting.address : x.timelock ? x.timelock.address : x.safe).toLowerCase();
    a.safe = x.safe.toLowerCase();
    if (x.vesting) {
      a.vesting = { address: x.vesting.address.toLowerCase(), months: x.vesting.months, offsetDays: x.vesting.offsetDays, atLaunchPercent: x.vesting.atLaunchPercent, beneficiary: x.vesting.beneficiary.toLowerCase() };
      if (x.vesting.claim) a.claim = { address: x.vesting.claim.address.toLowerCase(), root: x.vesting.claim.root, accounts: x.vesting.claim.count, sweepAfter: new Date(Number(x.vesting.claim.sweepAfter) * 1000).toISOString(), sweepTo: x.safe.toLowerCase() };
      else delete a.claim;
    } else {
      delete a.vesting;
      delete a.claim;
    }
    if (x.timelock) a.timelock = { address: x.timelock.address.toLowerCase(), delaySeconds: x.timelock.delaySeconds };
    else delete a.timelock;
  }
  const sys = (name) => ({
    address: r.safe[name].canonical.toLowerCase(), version: '1.4.1', block: 0, genesis: true, compiler: r.safe.compiler,
    runtimeCodeKeccak: r.safe[name].codeHash, codeMatchesCanonical: true, canonicalEthereum: r.safe[name].canonical,
    source: `@safe-global/safe-contracts@1.4.1 (${r.safe[name].sourceName}), vendored in contracts/vendor/safe-1.4.1`,
  });
  const contracts = {
    network: net.name === 'OysBio Chain' ? 'mainnet' : String(net.name || ''), chainId: r.chainId,
    contracts: { SafeL2: sys('SafeL2'), SafeProxyFactory: sys('SafeProxyFactory'), CompatibilityFallbackHandler: sys('CompatibilityFallbackHandler'), MultiSendCallOnly: sys('MultiSendCallOnly') },
    genesisSafes: [
      ...r.allocs.map((x) => ({ address: x.safe.toLowerCase(), allocation: x.key, label: `${x.label} (Safe)`, owners: x.owners, threshold: x.threshold })),
      ...(r.guardian ? [{ address: r.guardian.safe.toLowerCase(), allocation: null, label: 'Guardian (Safe)', owners: r.guardian.owners, threshold: r.guardian.threshold }] : []),
    ],
    vesting: r.allocs.filter((x) => x.vesting && !x.vesting.claim).map((x) => ({
      address: x.vesting.address.toLowerCase(), allocation: x.key, label: `${x.label} (vesting)`, beneficiary: x.vesting.beneficiary.toLowerCase(),
      amount: formatEther(x.vesting.amount), atLaunch: formatEther(x.vesting.atLaunch), releases: x.vesting.dates.map((d) => d.toISOString()), runtimeCodeKeccak: keccak256(r.vestingArt.deployedBytecode),
      compiler: r.vestingArt.compiler.version, source: 'contracts/src/OysBioVesting.sol', sourceSha256: r.vestingArt.sourceSha256,
    })),
    claims: r.allocs.filter((x) => x.vesting && x.vesting.claim).map((x) => ({
      address: x.vesting.claim.address.toLowerCase(), allocation: x.key, label: `${x.label} (claim)`, root: x.vesting.claim.root, accounts: x.vesting.claim.count,
      amount: formatEther(x.vesting.amount), launchPercent: x.vesting.atLaunchPercent, releases: x.vesting.dates.map((d) => d.toISOString()),
      sweepAfter: new Date(Number(x.vesting.claim.sweepAfter) * 1000).toISOString(), sweepTo: x.safe.toLowerCase(), runtimeCodeKeccak: keccak256(r.claimArt.deployedBytecode),
      compiler: r.claimArt.compiler.version, source: 'contracts/src/OysBioClaim.sol', sourceSha256: r.claimArt.sourceSha256,
    })),
  };
  if (r.guardian) {
    contracts.governance = {
      model: 'Company multisig + timelock (audit revision 7.1)',
      delaySeconds: r.delaySeconds,
      guardian: { address: r.guardian.safe.toLowerCase(), owners: r.guardian.owners, threshold: r.guardian.threshold, can: ['cancel queued operations', 'pause pausable contracts'] },
      timelocks: r.allocs.filter((x) => x.timelock).map((x) => ({
        address: x.timelock.address.toLowerCase(), allocation: x.key, label: `${x.label} (timelock)`, proposer: x.safe.toLowerCase(),
        cancellers: [x.safe.toLowerCase(), r.guardian.safe.toLowerCase()], executors: 'anyone', admin: 'none (self-administered)',
        delaySeconds: x.timelock.delaySeconds, block: 0, genesis: true, runtimeCodeKeccak: keccak256(r.timelockArt.deployedBytecode),
        compiler: r.timelockArt.compiler.version, source: 'contracts/src/OysBioTimelock.sol', sourceSha256: r.timelockArt.sourceSha256,
      })),
      treasury: r.allocs.flatMap((x) => [
        ...(x.vesting ? [{ address: x.vesting.address.toLowerCase(), label: x.vesting.claim ? `${x.label} (claim)` : x.timelock ? `${x.label} (vesting)` : x.label, kind: x.vesting.claim ? 'claim' : 'vesting' }] : []),
        ...(x.timelock ? [{ address: x.timelock.address.toLowerCase(), label: x.vesting ? `${x.label} (timelock)` : x.label, kind: 'timelock' }] : []),
        ...(x.vesting || x.timelock ? [] : [{ address: x.safe.toLowerCase(), label: x.label, kind: 'safe' }]),
      ]).concat(r.allocs.filter((x) => x.timelock || x.vesting).map((x) => ({ address: x.safe.toLowerCase(), label: `${x.label} (Safe)`, kind: 'safe' }))),
      pausable: [],
    };
  }
  const manifest = {
    chainId: r.chainId, network: net.name, genesisHash, genesisTime: new Date(Number(BigInt(r.genesis.timestamp)) * 1000).toISOString(),
    launchDate: r.launch.toISOString(), totalSupply: net.totalSupply, validators: r.validators,
    safeContracts: Object.fromEntries(['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly'].map((k) => [k, { address: r.safe[k].canonical, codeHash: r.safe[k].codeHash }])),
    allocations: r.allocs.map((x) => ({
      key: x.key, label: x.label, percent: x.percent, amount: formatEther(x.amount), safe: x.safe, owners: x.owners, threshold: x.threshold,
      safeSaltNonce: x.saltNonce.toString(), safeBalanceAtGenesis: formatEther(x.safeBalance),
      vesting: x.vesting ? {
        address: x.vesting.address, beneficiary: x.vesting.beneficiary, months: x.vesting.months, offsetDays: x.vesting.offsetDays, atLaunch: formatEther(x.vesting.atLaunch),
        locked: formatEther(x.vesting.amount), releases: x.vesting.dates.length, perRelease: formatEther(x.vesting.perRelease), dates: x.vesting.dates.map((d) => d.toISOString()),
        claim: x.vesting.claim ? {
          address: x.vesting.claim.address, root: x.vesting.claim.root, accounts: x.vesting.claim.count, launchPercent: x.vesting.atLaunchPercent,
          sweepAfter: new Date(Number(x.vesting.claim.sweepAfter) * 1000).toISOString(), sweepTo: x.safe, file: `claims-${x.key}.json`,
        } : null,
      } : null,
      timelock: x.timelock ? { address: x.timelock.address, delaySeconds: x.timelock.delaySeconds, balanceAtGenesis: formatEther(x.timelock.balance) } : null,
    })),
    governance: r.guardian ? { delayHours: r.delaySeconds / 3600, guardianSafe: r.guardian.safe, guardianOwners: r.guardian.owners, guardianThreshold: r.guardian.threshold } : null,
    gasFunding: { from: r.gasFrom, perOwner: formatEther(r.gasAmount), owners: r.gasOwners, total: formatEther(r.gasTotal) },
    warnings: r.warnings,
  };
  const L = [];
  L.push(`# OysBio Chain genesis manifest (chain ID ${r.chainId})`, '');
  L.push(`Genesis hash: \`${genesisHash || '(not computed: --no-init)'}\`  `, `Genesis time: ${manifest.genesisTime}  `, `Network Launch (vesting start): ${manifest.launchDate}  `, `Total supply: ${Number(net.totalSupply).toLocaleString('en-US')} OYS`, '');
  L.push('## Validators', '', ...r.validators.map((v) => `- \`${v}\``), '');
  L.push('## Allocations', '', '| Allocation | % | OYS | Held by | Safe (owners, threshold) |', '|---|---|---|---|---|');
  const heldBy = (x) => [x.vesting ? `${x.vesting.claim ? 'claim' : 'vesting'} \`${x.vesting.address}\`` : null, x.timelock ? `timelock \`${x.timelock.address}\`` : null].filter(Boolean).join(' → ') || 'Safe';
  for (const x of r.allocs) L.push(`| ${x.label} | ${x.percent} | ${Number(formatEther(x.amount)).toLocaleString('en-US')} | ${heldBy(x)} | \`${x.safe}\` (${x.threshold} of ${x.owners.length}) |`);
  L.push('');
  const oys = (v) => `${Number(formatEther(v)).toLocaleString('en-US')} OYS`;
  for (const x of r.allocs.filter((y) => y.vesting)) {
    const v = x.vesting;
    const to = x.timelock ? `timelock \`${x.timelock.address}\` (spent only through the ${x.timelock.delaySeconds / 3600}-hour public queue)` : `Safe \`${x.safe}\``;
    const shift = v.offsetDays ? `, ${v.offsetDays} days after the monthly launch date` : '';
    if (v.claim) {
      const launchPart = v.atLaunchPercent ? `${v.atLaunchPercent}% of each amount from launch, then the rest in ` : '';
      L.push(`### ${x.label}: claim`, '', `OysBioClaim \`${v.claim.address}\` holds ${oys(v.amount)} for ${v.claim.count} accounts (Merkle root \`${v.claim.root}\`, list and proofs in \`claims-${x.key}.json\`). Each account claims ${launchPart}${v.dates.length} equal parts (months ${v.months[0]} to ${v.months[1]} after launch${shift}): ${v.dates[0].toISOString().slice(0, 10)} to ${v.dates.at(-1).toISOString().slice(0, 10)}. Anyone may claim for a listed account; the OYS always go to that account. What is never claimed goes to Safe \`${x.safe}\` after ${new Date(Number(v.claim.sweepAfter) * 1000).toISOString().slice(0, 10)}.`, '');
      continue;
    }
    L.push(`### ${x.label}: vesting`, '');
    if (v.atLaunch > 0n) L.push(`${oys(v.atLaunch)} (${v.atLaunchPercent}%) free at launch in the ${x.timelock ? 'timelock' : 'Safe'}.`, '');
    L.push(`${v.dates.length} releases of ${oys(v.perRelease)} (months ${v.months[0]} to ${v.months[1]} after launch${shift}; the last release takes any rounding remainder) to ${to}: ${v.dates[0].toISOString().slice(0, 10)} to ${v.dates.at(-1).toISOString().slice(0, 10)}.`, '');
  }
  if (r.guardian) {
    L.push('## Governance', '', `Model: Company multisig + timelock. Every payment or rule change from a timelocked allocation is queued by that allocation's Safe and waits ${r.delaySeconds / 3600} hours in public before anyone can run it. The allocation's Safe and the guardian Safe can cancel a queued operation; nobody can shorten the delay except through a queued operation that itself waits the full delay.`, '');
    for (const x of r.allocs.filter((y) => y.timelock)) L.push(`- ${x.label} timelock \`${x.timelock.address}\`: proposer \`${x.safe}\`, cancellers \`${x.safe}\` and guardian \`${r.guardian.safe}\`, executor anyone, no admin.`);
    L.push(`- Guardian Safe \`${r.guardian.safe}\` (${r.guardian.threshold} of ${r.guardian.owners.length}): cancels queued operations and pauses pausable contracts; cannot queue or move funds.`, '');
  }
  L.push('## Safe owners', '');
  for (const x of r.allocs) L.push(`- ${x.label} (${x.threshold} of ${x.owners.length}): ${x.owners.map((o) => `\`${o}\``).join(', ')}`);
  if (r.guardian) L.push(`- Guardian (${r.guardian.threshold} of ${r.guardian.owners.length}): ${r.guardian.owners.map((o) => `\`${o}\``).join(', ')}`);
  L.push('', `Gas: ${formatEther(r.gasAmount)} OYS to each of the ${r.gasOwners.length} owners, from ${r.gasFrom} (${formatEther(r.gasTotal)} OYS in total).`, '');
  L.push('## Safe contracts (Safe 1.4.1, canonical addresses, same code as on Ethereum)', '');
  for (const [k, v] of Object.entries(manifest.safeContracts)) L.push(`- ${k}: \`${v.address}\` (code hash \`${v.codeHash}\`)`);
  if (r.warnings.length) L.push('', '## Warnings', '', ...r.warnings.map((w) => `- ${w}`));
  L.push('');
  return { network, contracts, manifest, markdown: L.join('\n') };
}

export function genesisHash(genesis) {
  const bin = path.join(ROOT, 'bin', process.platform === 'win32' ? 'oysbio.exe' : 'oysbio-linux-amd64');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oysbio-launch-'));
  const run = (args) => {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
    const text = String(r.stdout || '') + String(r.stderr || '');
    if (r.status !== 0) throw new Error(`oysbio ${args.at(-1)} failed: ${text.slice(-800)}`);
    return String(r.stdout || '');
  };
  try {
    const data = path.join(dir, 'data');
    fs.writeFileSync(path.join(dir, 'genesis.json'), JSON.stringify(genesis));
    run(['init', '--datadir', data, path.join(dir, 'genesis.json')]);
    const out = run(['--datadir', data, '--networkid', String(genesis.config.chainId), '--nodiscover', '--maxpeers', '0', '--port', '0',
      '--authrpc.port', String(40000 + Math.floor(Math.random() * 20000)), '--ipcdisable', '--verbosity', '0', '--exec', 'eth.getBlock(0).hash', 'console']);
    const m = out.match(/0x[0-9a-f]{64}/);
    if (!m) throw new Error('oysbio console did not print the genesis hash: ' + out.slice(-400));
    return m[0];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main() {
  const arg = (name, d) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const network = arg('--network', 'mainnet');
  const netFile = path.join(ROOT, 'chain', network, 'network.json');
  const planFile = path.resolve(arg('--plan', path.join(ROOT, 'chain', network, 'launch.json')));
  const outDir = path.resolve(arg('--out-dir', path.join(ROOT, 'chain', network, 'launch')));
  const gt = arg('--genesis-time');
  if (!fs.existsSync(planFile)) throw new PlanError(`${path.relative(ROOT, planFile)} not found: copy chain/${network}/launch.example.json and fill it in (docs/genesis-resmi.md)`);
  const net = readJson(netFile);
  const plan = readJson(planFile);
  const genesisTime = gt ? Math.floor(new Date(/^\d+$/.test(gt) ? Number(gt) * 1000 : gt).getTime() / 1000) : undefined;
  const r = buildLaunch({ net, plan, genesisTime });
  const hash = process.argv.includes('--no-init') ? null : genesisHash(r.genesis);
  const o = outputs(net, r, hash);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'genesis.json'), JSON.stringify(r.genesis, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'network.json'), JSON.stringify(o.network, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'contracts.json'), JSON.stringify(o.contracts, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(o.manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'manifest.md'), o.markdown);
  for (const x of r.allocs.filter((y) => y.vesting && y.vesting.claim)) {
    const c = x.vesting.claim;
    const file = { allocation: x.key, contract: c.address, chainId: r.chainId, root: c.root, total: c.tree.total.toString(), accounts: c.count, launchPercent: x.vesting.atLaunchPercent, releases: x.vesting.dates.map((d) => d.toISOString()), claims: c.tree.claims };
    fs.writeFileSync(path.join(outDir, `claims-${x.key}.json`), JSON.stringify(file, null, 2) + '\n');
  }
  console.log(o.markdown);
  console.log(`Written to ${path.relative(ROOT, outDir) || outDir}: genesis.json, network.json, contracts.json, manifest.json, manifest.md`);
  for (const w of r.warnings) console.warn('WARNING: ' + w);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error((e instanceof PlanError ? 'REFUSED: ' : '') + e.message);
    process.exit(1);
  });
}
