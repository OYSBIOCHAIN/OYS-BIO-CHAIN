// Holder staking ("Stake & earn", decided 26 November 2026) on the testnet: 5% flexible (unstake any
// time), 3 months 6%, 6 months 8%, 1 year 10%, 2 years 12%; minimum 100 OYS; total stake cap 8,000,000 OYS
// (8M x 12% x 4 years = 3.84M, inside the 4,000,000 Holder staking rewards allocation). Admin = the testnet
// timelock, guardian = the guardian Safe; the reward pool is funded from a DEV allocation like the
// mainnet plan funds it from the Holder staking rewards allocation. Writes chain/testnet/contracts.json
// (contracts.OysBioHolderStaking and section "holderStaking").
//   node contracts/scripts/deploy-holder-staking.mjs --rpc http://127.0.0.1:19545 [--fund 1000000] [--again]
import path from 'node:path';
import { getAddress, keccak256, parseEther, formatEther } from 'viem';
import { build } from './build.mjs';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
if (!net.info.testnet) throw new Error('Testnet only. Mainnet needs an independent audit and a legal opinion on a public staking yield.');
if ((await net.pub.getChainId()) !== net.info.chainId) throw new Error('wrong chain');
build();
const reg = readRegistry(net);
if (reg.holderStaking && !a.has('again')) { console.log(`already deployed at ${reg.holderStaking.address} (--again for a new one)`); process.exit(0); }
const G = reg.governance;
const admin = getAddress(a.get('admin', reg.contracts.OysBioTimelock.address));
const guardian = getAddress(a.get('guardian', G.guardian.address));
const deployerAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer'));
const deployer = wallet(net, deployerAcc);
const funderKey = a.get('funder', 'private');
const funderAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'dev-allocations'), (net.info.allocations || []).find((x) => x.key === funderKey).address);
const funder = wallet(net, funderAcc);
const D = 86400n;
const P = { min: parseEther('100'), cap: parseEther(String(a.get('cap', '8000000'))), locks: [0n, 90n * D, 180n * D, 365n * D, 730n * D], aprs: [500, 600, 800, 1000, 1200] };
const fund = parseEther(String(a.get('fund', '1000000')));
const wait = async (h) => { const r = await net.pub.waitForTransactionReceipt({ hash: h, timeout: 180000 }); if (r.status !== 'success') throw new Error(`reverted ${h}`); return r; };
const H = artifact('OysBioHolderStaking');
const r = await wait(await deployer.deployContract({ abi: H.abi, bytecode: H.bytecode, args: [admin, guardian, P.min, P.cap, P.locks, P.aprs] }));
const addr = r.contractAddress;
await wait(await funder.sendTransaction({ to: addr, value: fund }));
const rd = (fn) => net.pub.readContract({ address: addr, abi: H.abi, functionName: fn });
const checks = {
  'admin is the timelock': getAddress(await rd('admin')) === admin,
  'guardian is the guardian Safe': getAddress(await rd('guardian')) === guardian,
  'plans: flexible 5%, 3 months 6%, 6 months 8%, 1 year 10%, 2 years 12%': JSON.stringify((await rd('plans')).map((p) => [Number(p.lockSeconds) / 86400, p.aprBps])) === JSON.stringify([[0, 500], [90, 600], [180, 800], [365, 1000], [730, 1200]]),
  'pool funded, nothing staked': (await rd('rewardPool')) === fund && (await rd('totalStaked')) === 0n,
};
for (const [k, v] of Object.entries(checks)) console.log(`${v ? 'OK  ' : 'FAIL'} ${k}`);
if (Object.values(checks).some((v) => !v)) throw new Error('deploy checks failed');
if (reg.holderStaking) reg.holderStakingPrevious = [...(reg.holderStakingPrevious || []), { address: reg.holderStaking.address, replacedAt: new Date().toISOString() }];
reg.contracts.OysBioHolderStaking = { address: addr.toLowerCase(), version: '1.0.0', deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address, deployedAt: new Date().toISOString(), runtimeCodeKeccak: keccak256(await net.pub.getCode({ address: addr })), source: 'contracts/src/OysBioHolderStaking.sol', verified: false };
reg.holderStaking = {
  address: addr.toLowerCase(), deployBlock: Number(r.blockNumber), admin, guardian, minStake: '100', cap: formatEther(P.cap),
  plans: [[0, 500], [90, 600], [180, 800], [365, 1000], [730, 1200]].map(([d, b], i) => ({ plan: i, lockDays: d, aprBps: b })), funded: formatEther(fund), funder: funderAcc.address,
  note: 'Testnet. Decided 26 November 2026: 5% flexible (unstake any time) up to 12% for a 2-year lock (3 months 6%, 6 months 8%, 1 year 10%). Mainnet budget: Holder staking rewards allocation (4%, taken from Team), funded through its timelock.',
};
writeRegistry(net, reg);
console.log(`OysBioHolderStaking ${addr} (block ${r.blockNumber}); pool ${formatEther(fund)} ${net.info.symbol}`);
