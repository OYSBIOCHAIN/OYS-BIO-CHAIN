// OysBio DeFi on OysBio Mainnet (approved 29 November 2026): the AMM (WOYS, factory, router from
// contracts/vendor/uniswap-v2, Uniswap V2 with three edits) and the NFT market (OysBioNFTMarket 1.2.0), wired to the
// governance of the launch genesis (chain/mainnet/contracts.json):
//   factory   protocol fee ON (0.05% of every swap, as pool tokens) to the Treasury timelock; the fee setter is the
//             Treasury timelock (48-hour queue). The deployer sets the fee address and hands the fee setter over in
//             the two transactions right after the deployment and keeps no role.
//   market    admin and fee recipient = the Treasury timelock; fee 2%; creator royalty honoured up to 10%.
// No pools are created: the Mainnet has no second asset yet; anyone can create a pool once one exists.
// Each step is skipped when the registry already records it, so a run that stopped half way can be repeated.
//   OYSBIO_MAINNET_DEPLOY=yes node contracts/scripts/deploy-mainnet-defi.mjs --rpc <mainnet rpc> --mainnet-approval "<ref>"
// Rehearsal (the same script on a local copy chain with the Mainnet chain ID but another genesis, a throwaway
// deployer key from OYSBIO_REHEARSAL_KEY and a registry copy; refuses OysBio Mainnet itself):
//   node contracts/scripts/deploy-mainnet-defi.mjs --rehearsal --rpc http://127.0.0.1:<port> --registry <copy.json>
import path from 'node:path';
import fs from 'node:fs';
import { getAddress, keccak256, formatEther, parseEther } from 'viem';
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
if ((await net.pub.getChainId()) !== 69797) throw new Error('wrong chain');
const regFile = rehearsal ? path.resolve(String(a.get('registry'))) : null;
const reg = rehearsal ? JSON.parse(fs.readFileSync(regFile, 'utf8')) : readRegistry(net);
const save = (r) => (rehearsal ? fs.writeFileSync(regFile, JSON.stringify(r, null, 2) + '\n') : writeRegistry(net, r));
const approval = rehearsal ? 'rehearsal' : String(a.get('mainnet-approval'));
const deployer = wallet(net, deployerAcc);

const VENDOR = path.join(ROOT, 'contracts', 'vendor', 'uniswap-v2');
const ven = (n) => JSON.parse(fs.readFileSync(path.join(VENDOR, `${n}.json`), 'utf8'));
const PROV = JSON.parse(fs.readFileSync(path.join(VENDOR, 'PROVENANCE.json'), 'utf8'));
const [WOYS, Factory, Pair, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Pair', 'UniswapV2Router02'].map(ven);
if (keccak256(Pair.bytecode) !== PROV.initCodeHash) throw new Error('vendor files out of date: run scripts/vendor-swap.mjs');
build();
const M = artifact('OysBioNFTMarket');
const LP_NAME = (PROV.edits.find((e) => /constant name/.test(e.after)) || {}).after?.match(/'([^']+)'/)?.[1];

const tl = ((reg.governance && reg.governance.timelocks) || []).find((t) => t.allocation === 'treasury');
if (!tl) throw new Error('the registry has no Treasury timelock');
const TIMELOCK = getAddress(tl.address);
const FEE_BPS = 200;
if (!rehearsal) {
  // the admin must be the real timelock: a contract with the 48-hour delay of the registry
  const code = await net.pub.getCode({ address: TIMELOCK });
  if (!code || code === '0x') throw new Error(`no contract at the Treasury timelock ${TIMELOCK}`);
  const delay = await net.pub.readContract({ address: TIMELOCK, abi: [{ type: 'function', name: 'getMinDelay', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }], functionName: 'getMinDelay' });
  if (Number(delay) !== Number(reg.governance.delaySeconds)) throw new Error(`Treasury timelock delay ${delay}, registry says ${reg.governance.delaySeconds}`);
  console.log(`Treasury timelock ${TIMELOCK}: contract, delay ${Number(delay) / 3600} hours`);
}
const bal = await net.pub.getBalance({ address: deployerAcc.address });
console.log(`deployer ${deployerAcc.address}: ${formatEther(bal)} OYS`);
// about 10 million gas in all; on the Mainnet a unit of gas costs about 8 wei, so a thousandth of a coin is ample
if (bal < parseEther('0.001')) throw new Error('the deployer needs at least 0.001 OYS for gas');

const wait = async (h) => {
  const r = await net.pub.waitForTransactionReceipt({ hash: h, timeout: 240000 });
  if (r.status !== 'success') throw new Error(`reverted ${h}`);
  return r;
};
const rd = (address, abi, functionName, args = []) => net.pub.readContract({ address, abi, functionName, args });
const dep = async (art, args, gas) => wait(await deployer.deployContract({ abi: art.abi, bytecode: art.bytecode, args, gas }));
const entry = (r, extra) => ({ address: r.contractAddress.toLowerCase(), deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address, deployedAt: new Date().toISOString(), verified: false, approval, ...extra });
const vsrc = (name, which) => ({ source: `contracts/vendor/uniswap-v2/${which}`, compiler: ven(name).compiler.version });
const ZERO = /^0x0{40}$/;

// 1. WOYS
if (!reg.contracts.WOYS) {
  const r = await dep(WOYS, [], 1_500_000n);
  reg.contracts.WOYS = entry(r, vsrc('WOYS', 'standard-input-periphery.json (contracts/WOYS.sol)'));
  save(reg);
  console.log(`WOYS ${r.contractAddress}`);
}
const woys = getAddress(reg.contracts.WOYS.address);

// 2. factory, with the deployer as fee setter only for the next two transactions
if (!reg.contracts.UniswapV2Factory) {
  const r = await dep(Factory, [deployerAcc.address], 6_000_000n);
  reg.contracts.UniswapV2Factory = entry(r, vsrc('UniswapV2Factory', 'standard-input-core.json (contracts/UniswapV2Factory.sol)'));
  save(reg);
  console.log(`factory ${r.contractAddress}`);
}
const factory = getAddress(reg.contracts.UniswapV2Factory.address);
if (getAddress(await rd(factory, Factory.abi, 'feeToSetter')) === getAddress(deployerAcc.address)) {
  if (ZERO.test(await rd(factory, Factory.abi, 'feeTo'))) {
    await wait(await deployer.writeContract({ address: factory, abi: Factory.abi, functionName: 'setFeeTo', args: [TIMELOCK], gas: 120_000n }));
    console.log('protocol fee switched on, paid to the Treasury timelock');
  }
  await wait(await deployer.writeContract({ address: factory, abi: Factory.abi, functionName: 'setFeeToSetter', args: [TIMELOCK], gas: 120_000n }));
  console.log('fee setter handed to the Treasury timelock');
}

// 3. router
if (!reg.contracts.UniswapV2Router02) {
  const r = await dep(Router, [factory, woys], 6_000_000n);
  reg.contracts.UniswapV2Router02 = entry(r, vsrc('UniswapV2Router02', 'standard-input-periphery.json (contracts/UniswapV2Router02.sol)'));
  save(reg);
  console.log(`router ${r.contractAddress}`);
}
const router = getAddress(reg.contracts.UniswapV2Router02.address);

// 4. market
if (!reg.contracts.OysBioNFTMarket) {
  const r = await dep(M, [TIMELOCK, TIMELOCK, FEE_BPS], 3_000_000n);
  reg.contracts.OysBioNFTMarket = entry(r, { version: '1.2.0', source: 'contracts/src/OysBioNFTMarket.sol', runtimeCodeKeccak: keccak256(await net.pub.getCode({ address: r.contractAddress })) });
  save(reg);
  console.log(`market ${r.contractAddress}`);
}
const market = getAddress(reg.contracts.OysBioNFTMarket.address);

// 5. read everything back before the registry sections are written
const checks = {
  'WOYS is "Wrapped OYS" (WOYS), 18 decimals, nothing wrapped': (await rd(woys, WOYS.abi, 'name')) === 'Wrapped OYS' && (await rd(woys, WOYS.abi, 'symbol')) === 'WOYS' && (await rd(woys, WOYS.abi, 'decimals')) === 18,
  'factory: protocol fee on, paid to the Treasury timelock': getAddress(await rd(factory, Factory.abi, 'feeTo')) === TIMELOCK,
  'factory: the fee setter is the Treasury timelock; the deployer keeps no role': getAddress(await rd(factory, Factory.abi, 'feeToSetter')) === TIMELOCK,
  'factory: no pools': (await rd(factory, Factory.abi, 'allPairsLength')) === 0n,
  'router points at this factory and WOYS': getAddress(await rd(router, Router.abi, 'factory')) === factory && getAddress(await rd(router, Router.abi, 'WETH')) === woys,
  'market: admin and fee recipient are the Treasury timelock, fee 2%, not paused, no pending admin': getAddress(await rd(market, M.abi, 'admin')) === TIMELOCK && getAddress(await rd(market, M.abi, 'feeRecipient')) === TIMELOCK && Number(await rd(market, M.abi, 'feeBps')) === FEE_BPS && (await rd(market, M.abi, 'paused')) === false && ZERO.test(await rd(market, M.abi, 'pendingAdmin')),
  'runtime code of WOYS, factory and market = the builds': keccak256(await net.pub.getCode({ address: woys })) === keccak256(WOYS.deployedBytecode) && keccak256(await net.pub.getCode({ address: factory })) === keccak256(Factory.deployedBytecode) && keccak256(await net.pub.getCode({ address: market })) === keccak256(M.deployedBytecode),
};
for (const [k, v] of Object.entries(checks)) console.log(`${v ? 'OK  ' : 'FAIL'} ${k}`);
if (Object.values(checks).some((v) => !v)) throw new Error('deploy checks failed; the registry sections were not written');

reg.swap = {
  name: 'OysBio DeFi', woys: woys.toLowerCase(), factory: factory.toLowerCase(), router: router.toLowerCase(), deployBlock: reg.contracts.WOYS.block,
  initCodeHash: PROV.initCodeHash, admin: TIMELOCK.toLowerCase(), feeToSetter: TIMELOCK.toLowerCase(), feeTo: TIMELOCK.toLowerCase(), feeBps: 30, protocolFee: 'on',
  protocolFeeNote: 'Of the 0.30% swap fee, 0.25% stays with liquidity providers and 0.05% (one sixth) is minted as pool tokens to feeTo at the next deposit or withdrawal.',
  lp: { name: LP_NAME, symbol: 'OYS-LP' }, engine: 'Uniswap V2 (GPL-3.0-or-later), 3 edits: contracts/vendor/uniswap-v2/PROVENANCE.json', pairs: [], listed: [],
  note: 'Mainnet. Constant-product AMM. Admin and fee address: the Treasury timelock (48 hours). No starting pools.', approval,
};
reg.market = {
  address: market.toLowerCase(), deployBlock: reg.contracts.OysBioNFTMarket.block, admin: TIMELOCK.toLowerCase(), feeRecipient: TIMELOCK.toLowerCase(), feeBps: FEE_BPS, maxFeeBps: 500, maxRoyaltyBps: 1000,
  note: 'Mainnet. Admin and fee address: the Treasury timelock (48 hours). Fixed-price ERC-721 sales for the native coin; the NFT stays with the seller until sold and must reach the buyer for the sale to complete. Fee 2%, creator royalty (ERC-2981) honoured up to 10%.', approval,
};
save(reg);
console.log(`OysBio DeFi deployed: WOYS ${woys}, factory ${factory}, router ${router}, market ${market}`);
console.log(`deployer balance left: ${formatEther(await net.pub.getBalance({ address: deployerAcc.address }))} OYS`);
