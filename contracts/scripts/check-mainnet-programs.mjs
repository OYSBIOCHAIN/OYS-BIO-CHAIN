// Independent check of the Mainnet programs (mining, validator staking, Stake & earn) as they stand on the
// chain: every parameter and role is read back from the contracts and compared with the tokenomics, not
// with the deploy script's own constants. On OysBio Mainnet it also checks the governance behind each
// contract: the timelock has code, a 48-hour delay and the allocation Safe as its proposer, and the
// allocation's vesting contract pays that same timelock, so the money for a program can only reach it
// through the public queue of the Safe that controls it. Read-only: sends nothing.
//   node contracts/scripts/check-mainnet-programs.mjs --rpc https://rpc.oys.bio
//   node contracts/scripts/check-mainnet-programs.mjs --rpc http://127.0.0.1:<port> --registry <rehearsal copy.json>
import path from 'node:path';
import fs from 'node:fs';
import { getAddress, parseEther, formatEther, keccak256, toHex, parseAbi } from 'viem';
import { ROOT, args, network, artifact } from './net.mjs';

const a = args();
const net = network('mainnet', a.get('rpc'));
const regFile = a.get('registry') ? path.resolve(String(a.get('registry'))) : path.join(ROOT, 'chain', 'mainnet', 'contracts.json');
const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'network.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'launch', 'manifest.json'), 'utf8'));
const genesis0 = (await net.pub.getBlock({ blockNumber: 0n })).hash;
const onMainnet = genesis0 === manifest.genesisHash;
const out = a.get('out');

const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note: String(note) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note !== '' ? ` (${note})` : ''}`);
};
const G = reg.governance;
const tl = (k) => getAddress(G.timelocks.find((t) => t.allocation === k).address);
const safe = (k) => getAddress(reg.genesisSafes.find((s) => s.allocation === k).address);
const guardian = getAddress(G.guardian.address);
const supply = parseEther(String(info.totalSupply));
const allocation = (k) => (supply * BigInt(Math.round(Number(info.allocations.find((x) => x.key === k).percent ?? info.allocations.find((x) => x.key === k).amount) * 100))) / 10000n;
const eq = (x, y) => String(x).toLowerCase() === String(y).toLowerCase();
const DAY = 86400n;
const deployer = (c) => (reg.contracts[c] && reg.contracts[c].deployer) || '';

console.log(`chain ${await net.pub.getChainId()}, block 0 ${genesis0}${onMainnet ? ' (OysBio Mainnet)' : ' (rehearsal copy)'}`);

// ---- mining ----
{
  const M = artifact('OysBioMining');
  const addr = reg.mining && reg.mining.address;
  check('mining: deployed and in the registry', addr && (await net.pub.getCode({ address: addr })) !== undefined, addr);
  const r = (fn, args = []) => net.pub.readContract({ address: addr, abi: M.abi, functionName: fn, args });
  const head = await net.pub.getBlock();
  const launch = BigInt(Math.floor(Date.parse(info.launchDate) / 1000));
  const startBlock = await r('startBlock');
  const startAt = head.timestamp + (startBlock - head.number) * BigInt(info.blockPeriodSeconds);
  check('mining: starts at Network Launch (block estimate within 2 days of the launch date)', startBlock > head.number && (startAt > launch ? startAt - launch : launch - startAt) <= 2n * DAY, `block ${startBlock}, about ${new Date(Number(startAt) * 1000).toISOString()}`);
  check('mining: admin is the Mining rewards timelock', eq(await r('admin'), tl('mining')));
  check('mining: guardian is the guardian Safe', eq(await r('guardian'), guardian));
  check('mining: no booster shop connected', eq(await r('booster'), '0x0000000000000000000000000000000000000000'));
  check('mining: not paused, pool empty, nothing paid', (await r('paused')) === false && (await net.pub.getBalance({ address: addr })) === 0n && (await r('totalPaid')) === 0n);
  const [epochBlocks, target, max, base, dur, fee, boost, cap, version] = await Promise.all(['epochBlocks', 'targetPerEpoch', 'maxPerEpoch', 'baseReward', 'durationEpochs', 'maxRelayFeeBps', 'maxBoostBps', 'freeDailyCap', 'VERSION'].map((f) => r(f)));
  const perDay = (86400n / (epochBlocks * BigInt(info.blockPeriodSeconds))) * target * base;
  check('mining: version 1.2.0 with the free daily limit', version === '1.2.0', version);
  check('mining: 0.1 OYS per solution, 125 per 5-minute round = at most 3,600 OYS a day', base === parseEther('0.1') && epochBlocks * BigInt(info.blockPeriodSeconds) === 300n && target === 125n && perDay === parseEther('3600'), `${formatEther(perDay)} a day`);
  check('mining: free mining at most 2 OYS per address per day (a booster removes it)', cap === parseEther('2'), formatEther(cap));
  check('mining: at most 3,600 a day, so the 4% allocation lasts at least 3 years', allocation('mining') / perDay >= 1095n, `${allocation('mining') / perDay} days at the full rate`);
  check('mining: runs until the pool is used up, round cap 2x, relay fee at most 10%, booster at most 3x', dur === 100000000n && max === 250n && fee === 1000n && boost === 30000n);
  let notStarted = false;
  try { await r('work'); } catch (e) { notStarted = /NotStarted|revert/i.test(e.message); }
  check('mining: no work accepted before the start block', notStarted);
  check('mining: deployer keeps no role', !eq(await r('admin'), deployer('OysBioMining')) && !eq(await r('guardian'), deployer('OysBioMining')));
}

// ---- validator staking ----
{
  const K = artifact('OysBioValidatorStaking');
  const addr = reg.staking && reg.staking.address;
  const r = (fn, args = []) => net.pub.readContract({ address: addr, abi: K.abi, functionName: fn, args });
  check('validator staking: deployed and in the registry', !!addr, addr);
  check('validator staking: admin is the Validator staking rewards timelock', eq(await r('admin'), tl('staking')));
  check('validator staking: registrar is the Validator staking rewards Safe (3 of 4)', eq(await r('registrar'), safe('staking')));
  check('validator staking: guardian is the guardian Safe', eq(await r('guardian'), guardian));
  check('validator staking: slashed stakes go to the Treasury timelock', eq(await r('treasury'), tl('treasury')));
  const [durations, aprs] = await r('terms');
  check('validator staking: 6 months 15%, 1 year 17%, 3 years 20%', JSON.stringify(durations.map((d) => Number(d / DAY))) === '[182,365,1095]' && JSON.stringify(aprs.map(Number)) === '[1500,1700,2000]');
  check('validator staking: 1,000,000 bond, 10 slots, 21-day unbonding, rewards on at most 1,000,000', (await r('minStake')) === parseEther('1000000') && (await r('maxValidators')) === 10n && (await r('unbondingPeriod')) === 21n * DAY && (await r('rewardCap')) === parseEther('1000000'));
  const yearly = await r('maxYearlyRewards');
  check('validator staking: 4 years at the most a year = the 8% allocation', yearly * 4n === allocation('staking'), `${formatEther(yearly)} a year`);
  check('validator staking: empty (nothing bonded, no validators, not paused)', (await r('totalLocked')) === 0n && (await r('activeCount')) === 0n && (await r('pendingCount')) === 0n && (await r('paused')) === false && (await net.pub.getBalance({ address: addr })) === 0n);
  check('validator staking: deployer keeps no role', ![await r('admin'), await r('registrar'), await r('guardian'), await r('treasury')].some((x) => eq(x, deployer('OysBioValidatorStaking'))));
}

// ---- Stake & earn ----
{
  const H = artifact('OysBioHolderStaking');
  const addr = reg.holderStaking && reg.holderStaking.address;
  const r = (fn, args = []) => net.pub.readContract({ address: addr, abi: H.abi, functionName: fn, args });
  check('Stake & earn: deployed and in the registry', !!addr, addr);
  check('Stake & earn: admin is the Holder staking rewards timelock', eq(await r('admin'), tl('holders')));
  check('Stake & earn: guardian is the guardian Safe', eq(await r('guardian'), guardian));
  check('Stake & earn: paused (no stake before the pool is funded)', (await r('paused')) === true);
  const plans = (await r('plans')).map((p) => [Number(p.lockSeconds) / 86400, p.aprBps, p.open]);
  check('Stake & earn: flexible 5%, 3 months 6%, 6 months 8%, 1 year 10%, 2 years 12%', JSON.stringify(plans) === JSON.stringify([[0, 500, true], [90, 600, true], [180, 800, true], [365, 1000, true], [730, 1200, true]]));
  const yearly = await r('maxYearlyRewards');
  check('Stake & earn: minimum 100, cap 8,000,000; 4 years at the most a year fits the 4% allocation', (await r('minStake')) === parseEther('100') && (await r('maxTotalStaked')) === parseEther('8000000') && yearly * 4n <= allocation('holders'), `${formatEther(yearly * 4n)} of ${formatEther(allocation('holders'))}`);
  check('Stake & earn: empty, no end date', (await r('totalStaked')) === 0n && (await r('totalOwed')) === 0n && (await r('rewardsEnd')) === 0n && (await net.pub.getBalance({ address: addr })) === 0n);
  check('Stake & earn: deployer keeps no role', !eq(await r('admin'), deployer('OysBioHolderStaking')) && !eq(await r('guardian'), deployer('OysBioHolderStaking')));
  const code = await net.pub.getCode({ address: addr });
  check('Stake & earn: runtime code is the audited build (no immutables, exact)', keccak256(code) === keccak256(H.deployedBytecode || H.runtimeBytecode || '0x'), keccak256(code));
}

// ---- governance behind the programs (only on OysBio Mainnet; the rehearsal chain has none) ----
if (onMainnet) {
  const T = artifact('OysBioTimelock');
  const V = parseAbi(['function beneficiary() view returns (address)']);
  const PROPOSER = keccak256(toHex('PROPOSER_ROLE'));
  for (const k of ['mining', 'staking', 'holders', 'treasury']) {
    const t = tl(k);
    const delay = await net.pub.readContract({ address: t, abi: T.abi, functionName: 'getMinDelay' });
    const prop = await net.pub.readContract({ address: t, abi: T.abi, functionName: 'hasRole', args: [PROPOSER, safe(k)] });
    check(`governance ${k}: timelock with a 48-hour delay, proposer = the ${k} Safe`, (await net.pub.getCode({ address: t })) && delay === 172800n && prop, t);
    if (k !== 'treasury' || reg.vesting.find((v) => v.allocation === k)) {
      const v = reg.vesting.find((x) => x.allocation === k);
      const b = v ? await net.pub.readContract({ address: v.address, abi: V, functionName: 'beneficiary' }) : null;
      check(`governance ${k}: the allocation's vesting contract pays that timelock`, v && eq(b, t), v ? v.address : 'no vesting');
    }
  }
}

const passed = results.filter((x) => x.ok).length;
console.log(`${passed}/${results.length}`);
if (out) fs.writeFileSync(path.resolve(ROOT, String(out)), JSON.stringify({ date: new Date().toISOString(), chain: onMainnet ? 'OysBio Mainnet' : 'rehearsal copy', genesis: genesis0, passed, total: results.length, results }, null, 2) + '\n');
process.exit(passed === results.length ? 0 : 1);
