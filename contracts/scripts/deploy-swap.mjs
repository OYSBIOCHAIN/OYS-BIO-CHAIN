// OysBio DeFi, the AMM: WOYS, the factory and the router from contracts/vendor/uniswap-v2 (Uniswap V2 with three
// edits, see PROVENANCE.json). The protocol fee is switched on at deployment: of the 0.30% swap fee, 0.25% stays with
// the liquidity providers and 0.05% is minted as pool tokens to the fee address. The factory is deployed with the
// deployer as fee setter, sets the fee address, then hands the fee setter to the admin timelock; the deployer keeps
// no role afterwards.
//   testnet: admin = the testnet timelock, fees to the testnet Treasury allocation; starting pools funded by the
//            testnet Liquidity allocation (pools of an earlier deployment are emptied back into it first).
//   mainnet: admin and fees = the Treasury timelock (48 hours). No starting pools: the mainnet has no other asset yet.
// Writes chain/<net>/contracts.json (contracts.WOYS / UniswapV2Factory / UniswapV2Router02 and section "swap").
//   node contracts/scripts/deploy-swap.mjs --network testnet --rpc http://127.0.0.1:19545 [--again] [--reuse-woys]
//   OYSBIO_MAINNET_DEPLOY=yes node contracts/scripts/deploy-swap.mjs --network mainnet --rpc <rpc> --mainnet-approval "<ref>"
import fs from 'node:fs';
import path from 'node:path';
import { getAddress, keccak256, parseUnits, formatUnits, maxUint256 } from 'viem';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, guardMainnet } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
guardMainnet(net, a);
if ((await net.pub.getChainId()) !== net.info.chainId) throw new Error('wrong chain');
const MAINNET = !net.info.testnet;
const VENDOR = path.join(ROOT, 'contracts', 'vendor', 'uniswap-v2');
const ven = (n) => JSON.parse(fs.readFileSync(path.join(VENDOR, `${n}.json`), 'utf8'));
const PROV = JSON.parse(fs.readFileSync(path.join(VENDOR, 'PROVENANCE.json'), 'utf8'));
const [WOYS, Factory, Pair, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Pair', 'UniswapV2Router02'].map(ven);
if (keccak256(Pair.bytecode) !== PROV.initCodeHash) throw new Error('vendor files out of date: run scripts/vendor-swap.mjs');
const LP_NAME = (PROV.edits.find((e) => /constant name/.test(e.after)) || {}).after?.match(/'([^']+)'/)?.[1];

const reg = readRegistry(net);
const deployerAcc = loadAccount(path.join(ROOT, 'keys', net.name, 'deployer'));
const deployer = wallet(net, deployerAcc);
const alloc = (key) => (net.info.allocations || []).find((x) => x.key === key);
const timelockOf = (key) => ((reg.governance && reg.governance.timelocks) || []).find((t) => t.allocation === key);
const admin = getAddress(a.get('admin', MAINNET ? timelockOf('treasury').address : reg.contracts.OysBioTimelock.address));
const feeTo = getAddress(a.get('fee-to', MAINNET ? timelockOf('treasury').address : alloc('treasury').address));
const wait = async (h) => {
  const r = await net.pub.waitForTransactionReceipt({ hash: h, timeout: 180000 });
  if (r.status !== 'success') throw new Error(`reverted ${h}`);
  return r;
};
const rd = (address, abi, functionName, args = []) => net.pub.readContract({ address, abi, functionName, args });
const GAS = { deploy: 6_000_000n, pair: 4_500_000n, tx: 300_000n };
const ZERO = /^0x0{40}$/;

// 1. contracts
if (!reg.swap || a.has('again')) {
  if (a.has('seed-only')) throw new Error('nothing deployed yet');
  const dep = async (art, args = []) => wait(await deployer.deployContract({ abi: art.abi, bytecode: art.bytecode, args, gas: GAS.deploy }));
  let woys, rw = null;
  if (a.has('reuse-woys') && reg.swap && reg.swap.woys) {
    woys = getAddress(reg.swap.woys);
    if (keccak256(await net.pub.getCode({ address: woys })) !== keccak256(WOYS.deployedBytecode)) throw new Error('the WOYS to reuse does not carry the vendored code');
  } else {
    rw = await dep(WOYS);
    woys = rw.contractAddress;
  }
  const rf = await dep(Factory, [deployerAcc.address]);
  const factory = rf.contractAddress;
  await wait(await deployer.writeContract({ address: factory, abi: Factory.abi, functionName: 'setFeeTo', args: [feeTo], gas: GAS.tx }));
  await wait(await deployer.writeContract({ address: factory, abi: Factory.abi, functionName: 'setFeeToSetter', args: [admin], gas: GAS.tx }));
  const rr = await dep(Router, [factory, woys]);
  const router = rr.contractAddress;
  const checks = {
    'WOYS is "Wrapped OYS" (WOYS), 18 decimals': (await rd(woys, WOYS.abi, 'name')) === 'Wrapped OYS' && (await rd(woys, WOYS.abi, 'symbol')) === 'WOYS' && (await rd(woys, WOYS.abi, 'decimals')) === 18,
    [`protocol fee on, paid to ${feeTo}`]: getAddress(await rd(factory, Factory.abi, 'feeTo')) === feeTo,
    [`fee setter handed to the admin timelock ${admin}; the deployer keeps no role`]: getAddress(await rd(factory, Factory.abi, 'feeToSetter')) === admin,
    'router points at this factory and WOYS': getAddress(await rd(router, Router.abi, 'factory')) === getAddress(factory) && getAddress(await rd(router, Router.abi, 'WETH')) === getAddress(woys),
    'runtime code = the vendored build': keccak256(await net.pub.getCode({ address: factory })) === keccak256(Factory.deployedBytecode),
  };
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? 'OK  ' : 'FAIL'} ${k}`);
  if (Object.values(checks).some((v) => !v)) throw new Error('deploy checks failed');
  if (reg.swap) reg.swapPrevious = [...(reg.swapPrevious || []), { ...reg.swap, replacedAt: new Date().toISOString() }];
  const entry = (r, name, which, address) => ({
    address: (address || r.contractAddress).toLowerCase(), ...(r ? { deployTx: r.transactionHash, block: Number(r.blockNumber) } : { reused: true }),
    deployer: deployerAcc.address, deployedAt: new Date().toISOString(), source: `contracts/vendor/uniswap-v2/${which}`, compiler: ven(name).compiler.version, verified: false,
  });
  if (rw) reg.contracts.WOYS = entry(rw, 'WOYS', 'standard-input-periphery.json (contracts/WOYS.sol)');
  reg.contracts.UniswapV2Factory = entry(rf, 'UniswapV2Factory', 'standard-input-core.json (contracts/UniswapV2Factory.sol)');
  reg.contracts.UniswapV2Router02 = entry(rr, 'UniswapV2Router02', 'standard-input-periphery.json (contracts/UniswapV2Router02.sol)');
  reg.swap = {
    name: 'OysBio DeFi', woys: woys.toLowerCase(), factory: factory.toLowerCase(), router: router.toLowerCase(), deployBlock: Number((rw || rf).blockNumber),
    initCodeHash: PROV.initCodeHash, admin: admin.toLowerCase(), feeToSetter: admin.toLowerCase(), feeTo: feeTo.toLowerCase(), feeBps: 30, protocolFee: 'on',
    protocolFeeNote: 'Of the 0.30% swap fee, 0.25% stays with liquidity providers and 0.05% (one sixth) is minted as pool tokens to feeTo at the next deposit or withdrawal.',
    lp: { name: LP_NAME, symbol: 'OYS-LP' }, engine: 'Uniswap V2 (GPL-3.0-or-later), 3 edits: contracts/vendor/uniswap-v2/PROVENANCE.json',
    pairs: [],
    note: MAINNET
      ? 'Mainnet. Constant-product AMM. Admin and fee address: the Treasury timelock (48 hours). No starting pools.'
      : 'Testnet. Constant-product AMM. Starting pools funded by the testnet Liquidity allocation at testnet prices (not market prices, the test assets have no value).',
  };
  writeRegistry(net, reg);
  console.log(`WOYS ${woys}${rw ? '' : ' (reused)'}\nfactory ${factory}\nrouter ${router}`);
}
const S = reg.swap;
if (MAINNET) {
  console.log('mainnet: no starting pools');
  process.exit(0);
}

// 2. testnet: empty the pools of the previous deployment back into the Liquidity allocation
const lpAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'dev-allocations'), alloc('liquidity').address);
const lp = wallet(net, lpAcc);
const deadline = async () => (await net.pub.getBlock()).timestamp + 1800n;
for (const old of (reg.swapPrevious || []).filter((p) => !p.emptied)) {
  const R = getAddress(old.router);
  for (const p of old.pairs || []) {
    const bal = await rd(p.address, Pair.abi, 'balanceOf', [lpAcc.address]);
    if (bal === 0n) continue;
    await wait(await lp.writeContract({ address: p.address, abi: Pair.abi, functionName: 'approve', args: [R, bal], gas: GAS.tx }));
    const w = old.woys.toLowerCase();
    if (p.token0 === w || p.token1 === w) {
      const token = p.token0 === w ? p.token1 : p.token0;
      await wait(await lp.writeContract({ address: R, abi: Router.abi, functionName: 'removeLiquidityETH', args: [token, bal, 0n, 0n, lpAcc.address, await deadline()], gas: GAS.tx }));
    } else {
      await wait(await lp.writeContract({ address: R, abi: Router.abi, functionName: 'removeLiquidity', args: [p.token0, p.token1, bal, 0n, 0n, lpAcc.address, await deadline()], gas: GAS.tx }));
    }
    console.log(`emptied old pool ${p.label} (${p.address})`);
  }
  old.emptied = new Date().toISOString();
  writeRegistry(net, reg);
}

// 3. testnet starting pools (testnet prices: 1 tOYS = 0.30 tUSD; tETH 3,000; tBNB 600; tSOL 150; tBTC 90,000)
const T = reg.testTokens;
const POOLS = [['TUSDC', '90000', '300000'], ['TUSDT', '90000', '300000'], ['TETH', '60', '600000'], ['TBNB', '150', '300000'], ['TSOL', '600', '300000'], ['TBTC', '1', '300000']];
const STABLE = ['TUSDC', 'TUSDT', '50000', '50000'];
const ERC20 = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] },
];
async function have(key, amount) {
  const t = T[key];
  const want = parseUnits(amount, t.decimals);
  let bal = await rd(t.address, ERC20, 'balanceOf', [lpAcc.address]);
  const max = parseUnits(t.maxMint, t.decimals);
  while (bal < want) {
    const n = want - bal > max ? max : want - bal;
    await wait(await lp.writeContract({ address: t.address, abi: ERC20, functionName: 'mint', args: [lpAcc.address, n], gas: GAS.tx }));
    bal += n;
  }
  if ((await rd(t.address, ERC20, 'allowance', [lpAcc.address, S.router])) < want) {
    await wait(await lp.writeContract({ address: t.address, abi: ERC20, functionName: 'approve', args: [S.router, maxUint256], gas: GAS.tx }));
  }
  return want;
}
const pairOf = async (x, y) => (await rd(S.factory, Factory.abi, 'getPair', [x, y])).toLowerCase();
const record = async (pair, label) => {
  if (S.pairs.some((p) => p.address === pair)) return;
  const [t0, t1] = await Promise.all([rd(pair, Pair.abi, 'token0'), rd(pair, Pair.abi, 'token1')]);
  S.pairs.push({ address: pair, label, token0: t0.toLowerCase(), token1: t1.toLowerCase(), verified: false });
  writeRegistry(net, reg);
};
for (const [key, tokenAmount, oysAmount] of POOLS) {
  const t = T[key];
  const existing = await pairOf(t.address, S.woys);
  if (!ZERO.test(existing)) { await record(existing, `${t.symbol}/tOYS`); continue; }
  const amount = await have(key, tokenAmount);
  await wait(await lp.writeContract({ address: S.router, abi: Router.abi, functionName: 'addLiquidityETH', args: [t.address, amount, amount, parseUnits(oysAmount, 18), lpAcc.address, await deadline()], value: parseUnits(oysAmount, 18), gas: GAS.pair }));
  await record(await pairOf(t.address, S.woys), `${t.symbol}/tOYS`);
  console.log(`${t.symbol}/tOYS pool: ${tokenAmount} ${t.symbol} + ${oysAmount} tOYS`);
}
{
  const [k0, k1, a0, a1] = STABLE;
  if (ZERO.test(await pairOf(T[k0].address, T[k1].address))) {
    const x = await have(k0, a0);
    const y = await have(k1, a1);
    await wait(await lp.writeContract({ address: S.router, abi: Router.abi, functionName: 'addLiquidity', args: [T[k0].address, T[k1].address, x, y, x, y, lpAcc.address, await deadline()], gas: GAS.pair }));
    console.log(`${T[k0].symbol}/${T[k1].symbol} pool: ${a0} + ${a1}`);
  }
  await record(await pairOf(T[k0].address, T[k1].address), `${T[k0].symbol}/${T[k1].symbol}`);
}
const q = await rd(S.router, Router.abi, 'getAmountsOut', [parseUnits('1000', 18), [S.woys, T.TUSDC.address]]);
console.log(`quote: 1,000 tOYS -> ${formatUnits(q[1], 6)} tUSDC`);
S.seededBy = lpAcc.address.toLowerCase();
S.seededAt = new Date().toISOString();
writeRegistry(net, reg);
console.log(`${S.pairs.length} pools in chain/testnet/contracts.json`);
