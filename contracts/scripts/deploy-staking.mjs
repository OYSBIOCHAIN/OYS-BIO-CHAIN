// Deploys OysBioValidatorStaking to the OysBio TESTNET, funds its reward pool from the testnet DEV
// "ecosystem" allocation, and registers the company's own testnet validator through it as a live
// example (its signing key is already in the signer set, so it can be activated at once). Records
// it in chain/testnet/contracts.json (section "staking" and contracts.OysBioValidatorStaking).
// Mainnet is refused: it needs an independent audit, a legal opinion on staking rewards and the
// owner's approval of the reward pool.
//
//   node contracts/scripts/deploy-staking.mjs --rpc http://127.0.0.1:19545 [--again] [--no-demo]
import fs from 'node:fs';
import path from 'node:path';
import { getAddress, parseEther, formatEther, keccak256 } from 'viem';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
if (!net.info.testnet) throw new Error('Testnet only. Mainnet needs an independent audit, a legal opinion and the owner\'s approval of the reward pool.');
const reg = readRegistry(net);
if (reg.staking && !a.has('again')) throw new Error(`Already deployed at ${reg.staking.address}. Use --again to deploy a new copy.`);
const G = reg.governance;
if (!G || !G.guardian || !G.governanceSafe || !reg.contracts.OysBioTimelock) throw new Error('The testnet governance is not deployed.');

// Decisions of 26 November 2026: approval by the company, 10 slots, no delegation, and lock terms of
// 6 months at 15%, 1 year at 17% and 3 years at 20%.
const P = {
  minStake: parseEther(String(a.get('min-stake', '1000000'))),
  maxValidators: BigInt(a.get('slots', '10')),
  unbonding: BigInt(a.get('unbonding-days', '21')) * 86400n,
  durations: [182n * 86400n, 365n * 86400n, 1095n * 86400n],
  aprs: [1500n, 1700n, 2000n],
};
P.aprBps = P.aprs[P.aprs.length - 1];
// Rewards count at most 1,000,000 of a stake, so 10 slots cost at most 2,000,000 a year: the Validator
// staking rewards allocation of 8,000,000 (8%) covers 4 years with every slot filled.
P.rewardCap = parseEther(String(a.get('reward-cap', '1000000')));
const years = BigInt(a.get('pool-years', '4'));
const pool = parseEther(String(a.get('fund', formatEther((P.rewardCap * P.maxValidators * P.aprBps * years) / 10000n))));
if (reg.staking && reg.staking.address) reg.stakingPrevious = [...(reg.stakingPrevious || []), { address: reg.staking.address, replacedAt: new Date().toISOString(), note: 'Earlier version; superseded.' }];
if (P.unbonding < 3n * 86400n) throw new Error('Unbonding must be longer than the 48-hour timelock, so a slash can still reach a leaving validator.');

const deployerAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer'));
const deployer = wallet(net, deployerAcc);
const admin = getAddress(a.get('admin', reg.contracts.OysBioTimelock.address));
const registrar = getAddress(a.get('registrar', deployerAcc.address));
const guardian = getAddress(a.get('guardian', G.guardian.address));
const treasury = getAddress(a.get('treasury', G.governanceSafe.address));
const alloc = (key) => (net.info.allocations || []).find((x) => x.key === key);
const funder = wallet(net, loadAccount(path.join(ROOT, 'keys', 'testnet', 'dev-allocations'), alloc(a.get('funder', 'ecosystem')).address));
const wait = async (hash) => {
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
  return r;
};
if ((await net.pub.getChainId()) !== net.info.chainId) throw new Error('the RPC is not the testnet');

const K = artifact('OysBioValidatorStaking');
const hash = await deployer.deployContract({ abi: K.abi, bytecode: K.bytecode, args: [admin, registrar, guardian, treasury, P.minStake, P.maxValidators, P.unbonding, P.rewardCap, P.durations, P.aprs] });
const r = await wait(hash);
const address = getAddress(r.contractAddress);
console.log(`OysBioValidatorStaking ${address} (block ${r.blockNumber}, gas ${r.gasUsed})`);
await wait(await funder.sendTransaction({ to: address, value: pool }));
console.log(`reward pool funded with ${formatEther(pool)} ${net.info.symbol} from the DEV ${a.get('funder', 'ecosystem')} allocation (${years} years at ${P.aprBps / 100n}% on ${P.maxValidators} full slots)`);

let demo = null;
if (!a.has('no-demo')) {
  // The company's own testnet validator, registered through staking by the DEV treasury account.
  const signers = (await net.pub.request({ method: 'clique_getSigners' })).map((x) => getAddress(x));
  const signer = signers[0];
  const opAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'dev-allocations'), alloc('treasury').address);
  const op = wallet(net, opAcc);
  await wait(await op.writeContract({ address, abi: K.abi, functionName: 'register', args: [signer, 'OysBio Validator 2 (OysBio, testnet)', 2n], value: P.minStake }));
  if (registrar === deployerAcc.address) {
    await wait(await deployer.writeContract({ address, abi: K.abi, functionName: 'activate', args: [opAcc.address] }));
  }
  demo = { operator: opAcc.address, signer, name: 'OysBio Validator 2 (OysBio, testnet)', stake: formatEther(P.minStake), activated: registrar === deployerAcc.address };
  console.log(`example validator: operator ${opAcc.address}, signing key ${signer} (in the signer set), ${demo.activated ? 'activated' : 'waiting for the registrar'}`);
}

const rd = (fn, args = []) => net.pub.readContract({ address, abi: K.abi, functionName: fn, args });
const checks = {
  'admin is the timelock': getAddress(await rd('admin')) === admin,
  'registrar': getAddress(await rd('registrar')) === registrar,
  'guardian is the guardian Safe': getAddress(await rd('guardian')) === guardian,
  'treasury is the governance Safe': getAddress(await rd('treasury')) === treasury,
  'minimum stake, slots, unbonding, reward cap': (await rd('minStake')) === P.minStake && (await rd('maxValidators')) === P.maxValidators && (await rd('unbondingPeriod')) === P.unbonding && (await rd('rewardCap')) === P.rewardCap,
  'yearly cost bounded: 10 x 1,000,000 x 20% = 2,000,000': (await rd('maxYearlyRewards')) === parseEther('2000000'),
  'lock terms 6 months 15%, 1 year 17%, 3 years 20%': JSON.stringify((await rd('terms')).map((x) => x.map(String))) === JSON.stringify([P.durations.map(String), P.aprs.map(String)]),
  'reward pool funded, stakes apart': (await rd('rewardPool')) === pool && (await rd('totalLocked')) === (demo ? P.minStake : 0n),
};
for (const [k, v] of Object.entries(checks)) console.log(`  ${v ? 'OK  ' : 'FAIL'} ${k}`);
if (Object.values(checks).some((v) => !v)) throw new Error('Post-deployment checks failed; the registry was not written.');

reg.contracts.OysBioValidatorStaking = {
  address: address.toLowerCase(), version: '1.2.0', deployTx: hash, block: Number(r.blockNumber), deployer: deployerAcc.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: K.compiler.version, optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris',
  source: 'contracts/src/OysBioValidatorStaking.sol', sourceSha256: K.sourceSha256, runtimeCodeKeccak: keccak256(await net.pub.getCode({ address })), verified: false,
  review: 'Internal review (audit report revision 7.5). Independent security review, a legal opinion on staking rewards and owner approval of the pool required before Mainnet.',
};
reg.staking = {
  address: address.toLowerCase(), deployBlock: Number(r.blockNumber), deployedAt: reg.contracts.OysBioValidatorStaking.deployedAt,
  admin, registrar, guardian, treasury, minStake: formatEther(P.minStake), maxValidators: Number(P.maxValidators), unbondingDays: Number(P.unbonding / 86400n),
  rewardCap: formatEther(P.rewardCap),
  terms: P.durations.map((d, i) => ({ term: i, days: Number(d / 86400n), aprBps: Number(P.aprs[i]) })), pool: formatEther(pool), demo,
  note: 'Testnet. Decisions of 26 November 2026: approval by the company before the vote, lock terms 6 months 15%, 1 year 17%, 3 years 20% from a pool funded from Ecosystem, 10 slots, no delegation. Registrar on the testnet is the deployer key; on Mainnet it is the company Safe.',
};
writeRegistry(net, reg);
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'staking-deploy-testnet.json'), JSON.stringify({ checks, staking: reg.staking }, null, 2) + '\n');
console.log('registry updated: chain/testnet/contracts.json');
