// Deploys OysBioMining (proof-of-work mining of OYS from a funded pool) and OysBioBoosterShop (mining
// boosters paid in a stablecoin) to the OysBio TESTNET and records them in
// chain/testnet/contracts.json (sections "mining", contracts.OysBioMining, contracts.OysBioBoosterShop).
// Mainnet is refused: the pool comes out of the Ecosystem allocation and needs the owner's written
// approval, the contracts need an independent audit, and selling boosters needs a legal opinion.
//
//   node contracts/scripts/deploy-mining.mjs --rpc http://127.0.0.1:19545 --relayer 0x... [--again]
//
// --relayer is the address of the hot key on the explorer server (keys/testnet/mining-relayer) that
// submits solutions for miners without gas money; it is created on that server and never leaves it.
// The pool is funded from the testnet DEV "ecosystem" allocation, like the mainnet plan.
import fs from 'node:fs';
import path from 'node:path';
import { getAddress, isAddress, parseEther, formatEther, parseUnits, keccak256 } from 'viem';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
if (!net.info.testnet) throw new Error('Testnet only. Mainnet needs the owner\'s approval of the pool, an independent audit and a legal opinion on boosters.');
const relayer = a.get('relayer');
if (!isAddress(String(relayer))) throw new Error('Give --relayer (address of the hot key keys/testnet/mining-relayer on the explorer server).');
const reg = readRegistry(net);
if (reg.mining && !a.has('again')) throw new Error(`Already deployed at ${reg.mining.address}. Use --again to deploy a new copy and replace the registry entry.`);
const G = reg.governance;
if (!G || !G.guardian || !G.governanceSafe || !reg.contracts.OysBioTimelock) throw new Error('The testnet governance (timelock, Safe, guardian) is not deployed: contracts/scripts/deploy-governance.mjs');
const usd = reg.testTokens && reg.testTokens.TUSD;
if (!usd) throw new Error('No test stablecoin (testTokens.TUSD) on the testnet.');
const admin = getAddress(a.get('admin', reg.contracts.OysBioTimelock.address));
const guardian = getAddress(a.get('guardian', G.guardian.address));
const shopOwner = getAddress(a.get('shop-owner', G.governanceSafe.address));
const treasury = getAddress(a.get('treasury', G.governanceSafe.address));

const TWO256 = 1n << 256n;
const BLOCK = Number(net.info.blockPeriodSeconds || 3);
const DAY_BLOCKS = BigInt(Math.round(86400 / BLOCK));
// The mainnet parameters, used unchanged on the testnet so the testnet shows what mainnet does.
// Mining 1.2.0 (decided 26 November 2026): 0.1 per solution, 125 per round (at most 3,600 a day), free limit
// 2 OYS per address per UTC day, a booster removes it; runs until the pool is used up.
const config = {
  startBlock: 0n,
  epochBlocks: 100n,
  targetPerEpoch: 125n,
  maxPerEpoch: 250n,
  initialTarget: TWO256 / BigInt(a.get('initial-work', '800000')),
  maxTarget: TWO256 / 65536n,
  baseReward: parseEther(String(a.get('reward', '0.1'))),
  durationEpochs: 100000000n, // no end date in practice: until the pool is used up
  maxRelayFeeBps: 1000n,
  maxBoostBps: 30000n,
  freeDailyCap: parseEther(String(a.get('free-cap', '2'))),
};
const pool = parseEther('4000000');
const fund = parseEther(String(a.get('fund', formatEther(pool))));
const relayerGas = parseEther(String(a.get('relayer-gas', '20')));
// Booster tiers: price in USD, multiplier, 30 days.
const TIERS = [[100, 11000], [500, 12500], [1000, 15000], [5000, 20000], [10000, 25000]];

const deployerAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer'));
const deployer = wallet(net, deployerAcc);
const eco = (net.info.allocations || []).find((x) => x.key === 'ecosystem');
const funderAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'dev-allocations'), (net.info.allocations || []).find((x) => x.key === a.get('funder', 'ecosystem')).address);
const funder = wallet(net, funderAcc);
const id = await net.pub.getChainId();
if (id !== net.info.chainId) throw new Error(`${net.rpc} serves chain ${id}, not the testnet (${net.info.chainId}).`);
const wait = async (hash) => {
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
  return r;
};
console.log(`deployer ${deployerAcc.address}: ${formatEther(await net.pub.getBalance({ address: deployerAcc.address }))} ${net.info.symbol}`);
console.log(`ecosystem (DEV) ${funderAcc.address}: ${formatEther(await net.pub.getBalance({ address: funderAcc.address }))} ${net.info.symbol}`);

// 1. Mining, with the deployer as admin until the booster shop is connected.
const M = artifact('OysBioMining');
const mh = await deployer.deployContract({ abi: M.abi, bytecode: M.bytecode, args: [deployerAcc.address, guardian, config] });
const mr = await wait(mh);
const mining = getAddress(mr.contractAddress);
console.log(`OysBioMining ${mining} (block ${mr.blockNumber}, gas ${mr.gasUsed})`);

// 2. Booster shop: tiers added by the deployer, then owned by the governance Safe.
const B = artifact('OysBioBoosterShop');
const sh = await deployer.deployContract({ abi: B.abi, bytecode: B.bytecode, args: [mining, getAddress(usd.address), deployerAcc.address, deployerAcc.address, treasury] });
const sr = await wait(sh);
const shop = getAddress(sr.contractAddress);
console.log(`OysBioBoosterShop ${shop} (block ${sr.blockNumber}, gas ${sr.gasUsed})`);
for (const [price, bps] of TIERS) {
  await wait(await deployer.writeContract({ address: shop, abi: B.abi, functionName: 'addTier', args: [parseUnits(String(price), usd.decimals), bps, 30n * DAY_BLOCKS] }));
}
await wait(await deployer.writeContract({ address: mining, abi: M.abi, functionName: 'setBooster', args: [shop] }));
await wait(await deployer.writeContract({ address: shop, abi: B.abi, functionName: 'transferOwnership', args: [shopOwner] }));
await wait(await deployer.writeContract({ address: mining, abi: M.abi, functionName: 'transferAdmin', args: [admin] }));

// 3. Pool and relayer gas.
await wait(await funder.sendTransaction({ to: mining, value: fund }));
console.log(`pool funded with ${formatEther(fund)} ${net.info.symbol} from the ecosystem allocation`);
const bal = await net.pub.getBalance({ address: getAddress(relayer) });
if (bal < relayerGas) {
  await wait(await deployer.sendTransaction({ to: getAddress(relayer), value: relayerGas - bal }));
  console.log(`relayer ${relayer} topped up to ${formatEther(relayerGas)} ${net.info.symbol}`);
}

const rd = (fn, args = []) => net.pub.readContract({ address: mining, abi: M.abi, functionName: fn, args });
const rs = (fn, args = []) => net.pub.readContract({ address: shop, abi: B.abi, functionName: fn, args });
const w = await rd('work');
const tiers = await rs('tiers');
const checks = {
  'mining admin is the timelock': getAddress(await rd('admin')) === admin,
  'guardian is the guardian Safe': getAddress(await rd('guardian')) === guardian,
  'booster is the shop': getAddress(await rd('booster')) === shop,
  'shop owner is the governance Safe': getAddress(await rs('owner')) === shopOwner,
  'shop pays the treasury': getAddress(await rs('treasury')) === treasury,
  'shop sells in the test stablecoin': getAddress(await rs('paymentToken')) === getAddress(usd.address),
  [`${TIERS.length} tiers`]: tiers.length === TIERS.length && tiers.every((t, i) => t.boostBps === TIERS[i][1] && t.active),
  'not paused': (await rd('paused')) === false,
  'pool funded, free limit 2 a day': (await net.pub.getBalance({ address: mining })) === fund && (await rd('freeDailyCap')) === config.freeDailyCap,
  'epoch 0 is open with a challenge': w[0] === 0n && /^0x[0-9a-f]{64}$/.test(w[1]),
  'target and reward as configured': w[2] === config.initialTarget && w[4] === config.baseReward,
};
for (const [k, v] of Object.entries(checks)) console.log(`  ${v ? 'OK  ' : 'FAIL'} ${k}`);
if (Object.values(checks).some((v) => !v)) throw new Error('Post-deployment checks failed; the registry was not written.');

const entry = async (name, address, r, hash, art) => ({
  address: address.toLowerCase(), version: name === 'OysBioMining' ? '1.1.0' : '1.0.0', deployTx: hash, block: Number(r.blockNumber), deployer: deployerAcc.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: art.compiler.version, optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris',
  source: `contracts/src/${name}.sol`, sourceSha256: art.sourceSha256, runtimeCodeKeccak: keccak256(await net.pub.getCode({ address })), verified: false,
  review: 'Internal review (audit report revision 7.4). Independent security review, owner approval of the pool and a legal opinion on boosters required before Mainnet.',
});
if (reg.mining && reg.mining.address) {
  reg.miningPrevious = [...(reg.miningPrevious || []), { address: reg.mining.address, deployBlock: reg.mining.deployBlock, replacedAt: new Date().toISOString(), note: 'Earlier testnet version; superseded.' }];
}
reg.contracts.OysBioMining = await entry('OysBioMining', mining, mr, mh, M);
reg.contracts.OysBioBoosterShop = await entry('OysBioBoosterShop', shop, sr, sh, B);
const s = (v) => v.toString();
reg.mining = {
  address: mining.toLowerCase(), deployBlock: Number(mr.blockNumber), deployedAt: reg.contracts.OysBioMining.deployedAt,
  admin, guardian, relayer: getAddress(relayer), funder: funderAcc.address, funded: formatEther(fund),
  config: Object.fromEntries(Object.entries(config).map(([k, v]) => [k, s(v)])),
  boosterShop: { address: shop.toLowerCase(), deployBlock: Number(sr.blockNumber), owner: shopOwner, operator: deployerAcc.address, treasury, paymentToken: usd.address.toLowerCase(), paymentSymbol: usd.symbol, paymentDecimals: usd.decimals, tiers: TIERS.map(([price, bps]) => ({ priceUsd: price, boostBps: bps, days: 30 })) },
  note: 'Testnet. Same parameters as mainnet (mining 1.2.0): 0.1 per solution, 125 per 100-block round (at most 3,600 a day), free mining at most 2 per address per UTC day, runs until the pool (4,000,000) is used up; boosters 1.1x to 2.5x for 30 days at 100 to 10,000 USD remove the daily limit.',
};
writeRegistry(net, reg);
console.log('registry updated: chain/testnet/contracts.json');
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'mining-deploy-testnet.json'), JSON.stringify({ checks, mining: reg.mining }, null, 2) + '\n');
