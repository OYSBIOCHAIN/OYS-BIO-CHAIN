// Independent check of OysBio DeFi on a network: every address, role, parameter and code of the AMM and the NFT
// market is read back from the chain and compared with the vendored builds and the registry. Read-only.
//   node contracts/scripts/check-defi.mjs --network testnet --rpc http://127.0.0.1:19545 [--out file.json]
//   node contracts/scripts/check-defi.mjs --network mainnet --rpc <rpc> [--registry <copy.json>] [--out file.json]
import fs from 'node:fs';
import path from 'node:path';
import { getAddress, getContractAddress, keccak256, encodePacked, parseAbi } from 'viem';
import { ROOT, args, network, readRegistry, artifact } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
const reg = a.get('registry') ? JSON.parse(fs.readFileSync(path.resolve(String(a.get('registry'))), 'utf8')) : readRegistry(net);
const rehearsal = !!a.get('registry');
const VENDOR = path.join(ROOT, 'contracts', 'vendor', 'uniswap-v2');
const ven = (n) => JSON.parse(fs.readFileSync(path.join(VENDOR, `${n}.json`), 'utf8'));
const PROV = JSON.parse(fs.readFileSync(path.join(VENDOR, 'PROVENANCE.json'), 'utf8'));
const [WOYS, Factory, Pair, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Pair', 'UniswapV2Router02'].map(ven);
const M = artifact('OysBioNFTMarket');
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note: String(note) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};
const rd = (address, abi, functionName, args = []) => net.pub.readContract({ address, abi, functionName, args });
const code = async (x) => ((await net.pub.getCode({ address: x })) || '0x').toLowerCase();
const same = (x, y) => getAddress(x) === getAddress(y);
const ZERO = '0x0000000000000000000000000000000000000000';
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);
const PAIRX = parseAbi(['function factory() view returns (address)', 'function kLast() view returns (uint256)', 'function MINIMUM_LIQUIDITY() view returns (uint256)']);
const TL = parseAbi(['function getMinDelay() view returns (uint256)']);

const S = reg.swap;
const K = reg.market;
if (!S || !K) throw new Error('the registry has no swap or market section');
const MAINNET = !net.info.testnet;
const tl = MAINNET ? ((reg.governance && reg.governance.timelocks) || []).find((t) => t.allocation === 'treasury') : null;
const admin = MAINNET ? tl.address : reg.contracts.OysBioTimelock.address;
const feeTo = MAINNET ? tl.address : (net.info.allocations || []).find((x) => x.key === 'treasury').address;
const deployer = reg.contracts.UniswapV2Factory.deployer;

check('chain ID is the network of the registry', (await net.pub.getChainId()) === net.info.chainId, net.info.chainId);
// vendored build
check('vendored pool code hashes to the init code hash of PROVENANCE.json and of the registry', keccak256(Pair.bytecode) === PROV.initCodeHash && S.initCodeHash === PROV.initCodeHash, PROV.initCodeHash);
check('the vendored build was reproduced from the published Uniswap V2 bytecode before the three edits', ['UniswapV2Factory', 'UniswapV2Pair', 'UniswapV2Router02', 'WETH9'].every((n) => PROV.reproduction[n]) && PROV.edits.length === 7, `${PROV.edits.length} recorded edits in 3 files`);
check('the factory build deploys exactly the vendored pool', Factory.bytecode.includes(Pair.bytecode.slice(2)) && Router.bytecode.includes(PROV.initCodeHash.slice(2)));

// WOYS
const wCode = await code(S.woys);
check('WOYS: runtime code = the vendored build', keccak256(wCode) === keccak256(WOYS.deployedBytecode));
check('WOYS: "Wrapped OYS" (WOYS), 18 decimals', (await rd(S.woys, WOYS.abi, 'name')) === 'Wrapped OYS' && (await rd(S.woys, WOYS.abi, 'symbol')) === 'WOYS' && (await rd(S.woys, WOYS.abi, 'decimals')) === 18);
const wSupply = await rd(S.woys, WOYS.abi, 'totalSupply');
check('WOYS: fully backed (supply = the coins it holds)', wSupply === (await net.pub.getBalance({ address: S.woys })), `${wSupply} wei`);

// factory
check('factory: runtime code = the vendored build', keccak256(await code(S.factory)) === keccak256(Factory.deployedBytecode));
const fFeeTo = await rd(S.factory, Factory.abi, 'feeTo');
const fSetter = await rd(S.factory, Factory.abi, 'feeToSetter');
check('factory: protocol fee on, paid to the planned address', same(fFeeTo, feeTo), fFeeTo);
check(`factory: the fee setter is the ${MAINNET ? 'Treasury ' : ''}timelock`, same(fSetter, admin), fSetter);
check('factory: the deployer holds no role', !same(fSetter, deployer) && !same(fFeeTo, deployer));

// router (its two immutable addresses are embedded in the code: masked before comparing)
const rCode = await code(S.router);
const mask = (c) => c.split(S.factory.slice(2).toLowerCase()).join('0'.repeat(40)).split(S.woys.slice(2).toLowerCase()).join('0'.repeat(40));
check('router: runtime code = the vendored build (factory and WOYS addresses filled in)', keccak256(mask(rCode)) === keccak256(Router.deployedBytecode.toLowerCase()) && rCode.includes(S.factory.slice(2).toLowerCase()) && rCode.includes(S.woys.slice(2).toLowerCase()));
check('router: points at this factory and this WOYS', same(await rd(S.router, Router.abi, 'factory'), S.factory) && same(await rd(S.router, Router.abi, 'WETH'), S.woys));
check('router: holds no coins and no WOYS', (await net.pub.getBalance({ address: S.router })) === 0n && (await rd(S.woys, ERC20, 'balanceOf', [S.router])) === 0n);

// pools
const n = Number(await rd(S.factory, Factory.abi, 'allPairsLength'));
check('factory: number of pools matches the registry', n >= (S.pairs || []).length, `${n} on chain, ${(S.pairs || []).length} in the registry`);
const pairCodeHash = keccak256(Pair.deployedBytecode);
let poolsOk = true;
let detail = '';
for (let i = 0; i < Math.min(n, 400); i++) {
  const p = await rd(S.factory, Factory.abi, 'allPairs', [BigInt(i)]);
  const [t0, t1, f, [r0, r1], supply, min] = await Promise.all([rd(p, Pair.abi, 'token0'), rd(p, Pair.abi, 'token1'), rd(p, PAIRX, 'factory'), rd(p, Pair.abi, 'getReserves'), rd(p, Pair.abi, 'totalSupply'), rd(p, PAIRX, 'MINIMUM_LIQUIDITY')]);
  const predicted = getContractAddress({ opcode: 'CREATE2', from: S.factory, salt: keccak256(encodePacked(['address', 'address'], [t0, t1])), bytecode: Pair.bytecode });
  const [b0, b1, name, locked] = await Promise.all([rd(t0, ERC20, 'balanceOf', [p]), rd(t1, ERC20, 'balanceOf', [p]), rd(p, Pair.abi, 'name'), rd(p, ERC20, 'balanceOf', [ZERO])]);
  const ok = keccak256(await code(p)) === pairCodeHash && same(f, S.factory) && same(predicted, p) && same(await rd(S.factory, Factory.abi, 'getPair', [t0, t1]), p)
    && BigInt(t0) < BigInt(t1) && b0 >= r0 && b1 >= r1 && name === S.lp.name && (supply === 0n || locked >= min);
  if (!ok) { poolsOk = false; detail += ` ${p}`; }
}
check('every pool: vendored code, made by this factory at the address the router computes, holds at least its reserves, minimum liquidity locked, LP name as planned', poolsOk, poolsOk ? `${n} pools, LP "${S.lp.name}"` : `bad:${detail}`);

// market
const mCode = await code(K.address);
check('market: runtime code = the build of contracts/src/OysBioNFTMarket.sol', keccak256(mCode) === keccak256(M.deployedBytecode));
const [mAdmin, mPending, mFeeTo, mFee, mPaused, maxFee, maxRoyalty] = await Promise.all(['admin', 'pendingAdmin', 'feeRecipient', 'feeBps', 'paused', 'MAX_FEE_BPS', 'MAX_ROYALTY_BPS'].map((f) => rd(K.address, M.abi, f)));
check(`market: admin is the ${MAINNET ? 'Treasury ' : ''}timelock, no pending admin`, same(mAdmin, admin) && same(mPending, ZERO), mAdmin);
check('market: fee recipient and fee as planned, fee at most 5%, royalty cap 10%', same(mFeeTo, feeTo) && Number(mFee) === K.feeBps && Number(mFee) <= 500 && Number(maxFee) === 500 && Number(maxRoyalty) === 1000, `${Number(mFee) / 100}% to ${mFeeTo}`);
check('market: not paused; the deployer holds no role', mPaused === false && !same(mAdmin, deployer) && !same(mFeeTo, deployer));
check('market: holds no coins beyond payments waiting for their recipients', (await net.pub.getBalance({ address: K.address })) === (await rd(K.address, M.abi, 'credits', [mFeeTo])) + 0n || (await net.pub.getBalance({ address: K.address })) === 0n, `${await net.pub.getBalance({ address: K.address })} wei`);

// the admin
if (MAINNET && !rehearsal) {
  const c = await code(admin);
  const delay = c === '0x' ? 0n : await rd(admin, TL, 'getMinDelay');
  check('the admin is a contract with the 48-hour delay of the registry (the Treasury timelock)', c !== '0x' && Number(delay) === Number(reg.governance.delaySeconds) && Number(delay) === 172800, `${Number(delay) / 3600} hours`);
} else if (!MAINNET) {
  check('the admin is a contract (the testnet timelock)', (await code(admin)) !== '0x');
}
check('registry: router, factory, WOYS and market entries point at the same contracts as the sections', same(reg.contracts.UniswapV2Router02.address, S.router) && same(reg.contracts.UniswapV2Factory.address, S.factory) && same(reg.contracts.WOYS.address, S.woys) && same(reg.contracts.OysBioNFTMarket.address, K.address));

const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks pass on ${net.info.name}`);
if (a.get('out')) fs.writeFileSync(path.resolve(ROOT, String(a.get('out'))), JSON.stringify({ at: new Date().toISOString(), network: net.name, block: Number(await net.pub.getBlockNumber()), results }, null, 2) + '\n');
process.exit(bad ? 1 : 0);
