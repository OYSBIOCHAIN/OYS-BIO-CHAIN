// Mainnet mining and validator staking (approved 26 November 2026), with the same parameters as the testnet and the tokenomics, wired to the governance of the
// launch genesis (chain/mainnet/contracts.json):
//   OysBioMining         admin = Mining rewards timelock, guardian = guardian Safe; mining starts at the
//                        block estimated for Network Launch (launchDate in network.json), so no OYS is mined
//                        before TGE; the pool is filled from the Mining rewards timelock (48-hour queue).
//   OysBioValidatorStaking admin = Validator staking rewards timelock, registrar = the Validator staking
//                        rewards Safe, guardian = guardian Safe, slashed stakes to the Treasury timelock;
//                        the reward pool is filled from the Validator staking rewards timelock.
// The deployer keeps no role. The booster shop needs a stablecoin on OysBio Mainnet and is added later
// with setBooster through the Mining timelock.
//   OYSBIO_MAINNET_DEPLOY=yes node contracts/scripts/deploy-mainnet-programs.mjs --rpc <mainnet rpc> --mainnet-approval "<ref>"
// Rehearsal (the same script on a local copy chain with the Mainnet chain ID but another genesis, a
// throwaway deployer key from OYSBIO_REHEARSAL_KEY and a registry copy; refuses OysBio Mainnet itself):
//   node contracts/scripts/deploy-mainnet-programs.mjs --rehearsal --rpc http://127.0.0.1:<port> --registry <copy.json>
import path from 'node:path';
import fs from 'node:fs';
import { getAddress, keccak256, parseEther, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { build } from './build.mjs';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, guardMainnet } from './net.mjs';

const a = args();
const net = network('mainnet', a.get('rpc'));
const rehearsal = a.has('rehearsal');
let deployerAcc;
if (rehearsal) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'launch', 'manifest.json'), 'utf8'));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(String(a.get('rpc')))) throw new Error('rehearsal needs a local --rpc');
  if ((await net.pub.getBlock({ blockNumber: 0n })).hash === manifest.genesisHash) throw new Error('rehearsal refuses OysBio Mainnet');
  if (!a.get('registry') || !/^0x[0-9a-fA-F]{64}$/.test(process.env.OYSBIO_REHEARSAL_KEY || '')) throw new Error('rehearsal needs --registry and OYSBIO_REHEARSAL_KEY');
  deployerAcc = privateKeyToAccount(process.env.OYSBIO_REHEARSAL_KEY);
} else {
  guardMainnet(net, a);
  deployerAcc = loadAccount(path.join(ROOT, 'keys', 'mainnet', 'deployer'));
}
const w = wallet(net, deployerAcc);
if ((await net.pub.getChainId()) !== net.info.chainId) throw new Error('not OysBio Mainnet');
build();
const regFile = rehearsal ? path.resolve(String(a.get('registry'))) : null;
const reg = rehearsal ? JSON.parse(fs.readFileSync(regFile, 'utf8')) : readRegistry(net);
const save = (r) => (rehearsal ? fs.writeFileSync(regFile, JSON.stringify(r, null, 2) + '\n') : writeRegistry(net, r));
const G = reg.governance;
const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'network.json'), 'utf8'));
const tl = (k) => getAddress(G.timelocks.find((t) => t.allocation === k).address);
const safe = (k) => getAddress(reg.genesisSafes.find((s) => s.allocation === k).address);
const guardian = getAddress(G.guardian.address);
const wait = async (hash) => { const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 180000 }); if (r.status !== 'success') throw new Error(`reverted ${hash}`); return r; };
const approval = rehearsal ? 'rehearsal' : String(a.get('mainnet-approval'));

// Block of Network Launch, from the current block and the 3-second block period.
const head = await net.pub.getBlock();
const launch = BigInt(Math.floor(Date.parse(info.launchDate) / 1000));
const startBlock = head.number + (launch - head.timestamp) / BigInt(info.blockPeriodSeconds || 3);
if (startBlock <= head.number) throw new Error('Network Launch is in the past');
// --only mining,staking,holders limits the run (with --again: deploy that program again).
const only = a.get('only') ? String(a.get('only')).split(',') : null;
const want = (k) => !only || only.includes(k);

// Mining 1.2.0 (decided 26 November 2026: "free mining earns only 0.1-2 OYS; for more, use a booster";
// "it runs until the pool is empty"): 0.1 OYS per solution, 125 per 5-minute round = at most 3,600 OYS a day for all
// miners; an address without a booster earns at most 2 OYS per UTC day; no end date in practice (100,000,000
// rounds), mining runs until the pool is used up (4,000,000 OYS lasts at least 1,111 days).
if (want('mining') && (!reg.contracts.OysBioMining || a.has('again'))) {
  const TWO256 = 2n ** 256n;
  const config = {
    startBlock, epochBlocks: 100n, targetPerEpoch: 125n, maxPerEpoch: 250n, initialTarget: TWO256 / 800000n, maxTarget: TWO256 / 65536n,
    baseReward: parseEther('0.1'), durationEpochs: 100000000n, maxRelayFeeBps: 1000n, maxBoostBps: 30000n, freeDailyCap: parseEther('2'),
  };
  if (reg.mining) reg.miningPrevious = [...(reg.miningPrevious || []), { address: reg.mining.address, version: (reg.contracts.OysBioMining || {}).version, replacedAt: new Date().toISOString(), why: 'free daily cap (decided 26 November 2026); the old contract was never funded and never started' }];
  const M = artifact('OysBioMining');
  const r = await wait(await w.deployContract({ abi: M.abi, bytecode: M.bytecode, args: [tl('mining'), guardian, config] }));
  const addr = r.contractAddress;
  const rd = (fn) => net.pub.readContract({ address: addr, abi: M.abi, functionName: fn });
  if (getAddress(await rd('admin')) !== tl('mining') || getAddress(await rd('guardian')) !== guardian || (await rd('startBlock')) !== startBlock) throw new Error('mining roles or start differ');
  if ((await rd('freeDailyCap')) !== config.freeDailyCap) throw new Error('mining free cap differs');
  reg.contracts.OysBioMining = { address: addr.toLowerCase(), version: '1.2.0', deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address, deployedAt: new Date().toISOString(), runtimeCodeKeccak: keccak256(await net.pub.getCode({ address: addr })), source: 'contracts/src/OysBioMining.sol', verified: false, approval };
  reg.mining = {
    address: addr.toLowerCase(), deployBlock: Number(r.blockNumber), admin: tl('mining'), guardian, startBlock: startBlock.toString(), startEstimate: info.launchDate,
    config: Object.fromEntries(Object.entries(config).map(([k, v]) => [k, v.toString()])), maxPerDay: '3600', freeDailyCap: '2', funded: '0', boosterShop: null,
    note: 'Mainnet, approved 26 November 2026. Starts at the block estimated for Network Launch. Free mining (no booster) pays an address at most 2 OYS per UTC day; a booster removes the limit. 0.1 OYS per solution, at most 3,600 OYS a day for all miners, until the pool is used up. Pool filled from the Mining rewards timelock (48-hour public queue, Mining rewards Safe 3 of 4). Booster shop not yet deployed: it needs a stablecoin on OysBio Mainnet; connect it with setBooster through the Mining timelock.',
  };
  save(reg);
  console.log(`OysBioMining ${addr}: admin ${tl('mining')}, guardian ${guardian}, starts at block ${startBlock} (about ${info.launchDate}), 0.1 per solution, free limit 2 a day, until the pool is used up`);
}

if (want('staking') && (!reg.contracts.OysBioValidatorStaking || a.has('again'))) {
  const K = artifact('OysBioValidatorStaking');
  const P = { minStake: parseEther('1000000'), slots: 10n, unbonding: 21n * 86400n, rewardCap: parseEther('1000000'), durations: [182n * 86400n, 365n * 86400n, 1095n * 86400n], aprs: [1500n, 1700n, 2000n] };
  const r = await wait(await w.deployContract({ abi: K.abi, bytecode: K.bytecode, args: [tl('staking'), safe('staking'), guardian, tl('treasury'), P.minStake, P.slots, P.unbonding, P.rewardCap, P.durations, P.aprs] }));
  const addr = r.contractAddress;
  const rd = (fn) => net.pub.readContract({ address: addr, abi: K.abi, functionName: fn });
  if (getAddress(await rd('admin')) !== tl('staking') || getAddress(await rd('registrar')) !== safe('staking') || getAddress(await rd('guardian')) !== guardian) throw new Error('staking roles differ');
  reg.contracts.OysBioValidatorStaking = { address: addr.toLowerCase(), version: '1.2.0', deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address, deployedAt: new Date().toISOString(), runtimeCodeKeccak: keccak256(await net.pub.getCode({ address: addr })), source: 'contracts/src/OysBioValidatorStaking.sol', verified: false, approval };
  reg.staking = {
    address: addr.toLowerCase(), deployBlock: Number(r.blockNumber), admin: tl('staking'), registrar: safe('staking'), guardian, treasury: tl('treasury'),
    minStake: '1000000', maxValidators: 10, unbondingDays: 21, rewardCap: '1000000', terms: [{ term: 0, days: 182, aprBps: 1500 }, { term: 1, days: 365, aprBps: 1700 }, { term: 2, days: 1095, aprBps: 2000 }], pool: '0',
    note: 'Mainnet, approved 26 November 2026. Registrar = Validator staking rewards Safe (3 of 4). Reward pool filled from the Validator staking rewards timelock (48-hour public queue).',
  };
  save(reg);
  console.log(`OysBioValidatorStaking ${addr}: admin ${tl('staking')}, registrar ${safe('staking')}, guardian ${guardian}, slashes to ${tl('treasury')}`);
}
// Holder staking ("Stake & earn", approved 26 November 2026),
// same plans as the testnet: 5% flexible, 3 months 6%, 6 months 8%, 1 year 10%, 2 years 12%; minimum 100,
// cap 8,000,000 (8M x 12% x 4 years = 3.84M inside the 4M Holder staking rewards allocation). Deployed with
// the deployer as admin for two calls only: pause (no stakes before the pool is funded at Network Launch)
// and transferAdmin to the Holder staking rewards timelock. Opening = unpause through that timelock
// (48-hour public queue, Holder staking Safe 3 of 4) after the pool is funded from the same timelock.
if (want('holders') && (!reg.contracts.OysBioHolderStaking || a.has('again'))) {
  const H = artifact('OysBioHolderStaking');
  const D = 86400n;
  const P = { min: parseEther('100'), cap: parseEther('8000000'), locks: [0n, 90n * D, 180n * D, 365n * D, 730n * D], aprs: [500, 600, 800, 1000, 1200] };
  const r = await wait(await w.deployContract({ abi: H.abi, bytecode: H.bytecode, args: [deployerAcc.address, guardian, P.min, P.cap, P.locks, P.aprs] }));
  const addr = r.contractAddress;
  const write = async (fn, args = []) => wait(await w.writeContract({ address: addr, abi: H.abi, functionName: fn, args }));
  await write('pause');
  await write('transferAdmin', [tl('holders')]);
  const rd = (fn) => net.pub.readContract({ address: addr, abi: H.abi, functionName: fn });
  const checks = {
    'admin is the Holder staking rewards timelock': getAddress(await rd('admin')) === tl('holders'),
    'guardian is the guardian Safe': getAddress(await rd('guardian')) === guardian,
    'paused until the pool is funded': (await rd('paused')) === true,
    'plans: flexible 5%, 3 months 6%, 6 months 8%, 1 year 10%, 2 years 12%': JSON.stringify((await rd('plans')).map((p) => [Number(p.lockSeconds) / 86400, p.aprBps, p.open])) === JSON.stringify([[0, 500, true], [90, 600, true], [180, 800, true], [365, 1000, true], [730, 1200, true]]),
    'minimum 100, cap 8,000,000, nothing staked': (await rd('minStake')) === P.min && (await rd('maxTotalStaked')) === P.cap && (await rd('totalStaked')) === 0n,
  };
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? 'OK  ' : 'FAIL'} ${k}`);
  if (Object.values(checks).some((v) => !v)) throw new Error('holder staking checks failed');
  reg.contracts.OysBioHolderStaking = { address: addr.toLowerCase(), version: '1.0.0', deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address, deployedAt: new Date().toISOString(), runtimeCodeKeccak: keccak256(await net.pub.getCode({ address: addr })), source: 'contracts/src/OysBioHolderStaking.sol', verified: false, approval };
  reg.holderStaking = {
    address: addr.toLowerCase(), deployBlock: Number(r.blockNumber), admin: tl('holders'), guardian, fundingSafe: safe('holders'), minStake: '100', cap: '8000000',
    plans: [[0, 500], [90, 600], [180, 800], [365, 1000], [730, 1200]].map(([d, b], i) => ({ plan: i, lockDays: d, aprBps: b })), funded: '0', paused: true,
    note: 'Mainnet, approved 26 November 2026. Paused until Network Launch: the pool is funded from the Holder staking rewards timelock (4,000,000 OYS over months 1-48), then new stakes open with unpause through the same timelock (48-hour public queue, Holder staking Safe 3 of 4).',
  };
  save(reg);
  console.log(`OysBioHolderStaking ${addr}: admin ${tl('holders')}, guardian ${guardian}, paused`);
}
console.log(`deployer gas left ${formatEther(await net.pub.getBalance({ address: deployerAcc.address }))} OYS`);
