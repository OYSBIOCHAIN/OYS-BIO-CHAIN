// Rehearsal of the Mainnet deployment of OysBio DeFi: the exact deploy script runs against a local OysBio node with
// the Mainnet chain ID (69797) but its own genesis, a throwaway deployer key and a copy of the Mainnet registry; the
// independent checker reads everything back; then the freshly deployed contracts are used the way the first Mainnet
// users will use them (first pool, swaps, the protocol fee, an NFT sale). Nothing touches OysBio Mainnet.
//   node test/mainnet-defi-rehearsal.mjs        (from contracts/)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEther, maxUint256, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note: String(note) });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};
const node = (args, env = {}) => spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 600000 });
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'vendor', 'uniswap-v2', `${n}.json`), 'utf8'));
const SCRIPT = 'contracts/scripts/deploy-mainnet-defi.mjs';

const C = await startChain({ chainId: 69797, port: 32870, accounts: 3 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-defi-rehearsal-'));
try {
  const key = generatePrivateKey();
  const dep = privateKeyToAccount(key).address;
  await C.pub.waitForTransactionReceipt({ hash: await C.wallets[0].sendTransaction({ to: dep, value: parseEther('10') }) });
  const real = path.join(ROOT, 'chain', 'mainnet', 'contracts.json');
  const before = fs.readFileSync(real, 'utf8');
  const reg = JSON.parse(before);
  for (const k of ['WOYS', 'UniswapV2Factory', 'UniswapV2Router02', 'OysBioNFTMarket']) delete reg.contracts[k];
  delete reg.swap; delete reg.market;
  const regFile = path.join(tmp, 'contracts.json');
  fs.writeFileSync(regFile, JSON.stringify(reg, null, 2));
  const TIMELOCK = getAddress(reg.governance.timelocks.find((t) => t.allocation === 'treasury').address);

  const g1 = node([SCRIPT, '--rehearsal', '--rpc', 'https://rpc.oys.bio', '--registry', regFile], { OYSBIO_REHEARSAL_KEY: key });
  check('rehearsal refuses a non-local RPC', g1.status !== 0 && /local --rpc/.test(g1.stderr));
  const g2 = node([SCRIPT, '--rehearsal', '--rpc', C.url, '--registry', regFile], { OYSBIO_REHEARSAL_KEY: '' });
  check('rehearsal refuses to run without its own throwaway key', g2.status !== 0 && /OYSBIO_REHEARSAL_KEY/.test(g2.stderr));
  const g3 = node([SCRIPT, '--rpc', C.url], { OYSBIO_MAINNET_DEPLOY: '' });
  check('without --rehearsal the Mainnet guard asks for written approval', g3.status !== 0 && /Refusing to touch OysBio Mainnet/.test(g3.stderr));

  const run = node([SCRIPT, '--rehearsal', '--rpc', C.url, '--registry', regFile], { OYSBIO_REHEARSAL_KEY: key });
  process.stdout.write(run.stdout.split('\n').filter((l) => !/bytes runtime/.test(l)).map((l) => (l ? '    | ' + l : l)).join('\n'));
  check('the deploy script ran to the end on the copy chain', run.status === 0, run.status === 0 ? '' : run.stderr.slice(-400));
  check('the real Mainnet registry was not touched', fs.readFileSync(real, 'utf8') === before);
  const chk = node(['contracts/scripts/check-defi.mjs', '--network', 'mainnet', '--rpc', C.url, '--registry', regFile]);
  check('independent checker: every address, role, parameter and code as planned', chk.status === 0, chk.stdout.trim().split('\n').pop());
  if (chk.status !== 0) process.stdout.write(chk.stdout.split('\n').filter((l) => /^FAIL/.test(l)).join('\n') + '\n');
  const again = node([SCRIPT, '--rehearsal', '--rpc', C.url, '--registry', regFile], { OYSBIO_REHEARSAL_KEY: key });
  check('a second run deploys nothing twice', again.status === 0 && !/^(WOYS|factory|router|market) 0x/m.test(again.stdout), again.status === 0 ? '' : again.stderr.slice(-300));
  const gas = parseEther('10') - (await C.pub.getBalance({ address: dep }));
  check('the whole deployment costs under 0.05 OYS even at the 1 gwei of this test chain (on the Mainnet a unit of gas costs about 8 wei)', gas < parseEther('0.05'), `${Number(gas) / 1e18} OYS here`);

  // Use it: the first pool, swaps both ways, the protocol fee, an NFT sale
  const R = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  const [W, U, B] = C.wallets;
  const [Factory, Pair, Router, S, NFT, M] = [ven('UniswapV2Factory'), ven('UniswapV2Pair'), ven('UniswapV2Router02'), art('SimpleToken'), art('OysBioStudioNFT'), art('OysBioNFTMarket')];
  const wr = async (wallet, address, abi, functionName, args = [], value = 0n, gas = 600_000n) => {
    const r = await C.pub.waitForTransactionReceipt({ hash: await wallet.writeContract({ address, abi, functionName, args, value, gas }) });
    if (r.status !== 'success') throw new Error(`${functionName} reverted`);
    return r;
  };
  const rd = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
  const deploy = async (wallet, a, args) => (await C.pub.waitForTransactionReceipt({ hash: await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, gas: 5_000_000n }) })).contractAddress;
  const d = (await C.pub.getBlock()).timestamp + 3600n;
  const tok = await deploy(W, S, ['First Token', 'FIRST']);
  await wr(W, tok, S.abi, 'approve', [R.swap.router, maxUint256]);
  await wr(W, R.swap.router, Router.abi, 'addLiquidityETH', [tok, parseEther('1000'), 0n, 0n, W.account.address, d], parseEther('100'), 4_500_000n);
  const pair = await rd(R.swap.factory, Factory.abi, 'getPair', [tok, R.swap.woys]);
  check('anyone can create the first pool through the router (OYS + a token)', !/^0x0{40}$/.test(pair) && (await rd(pair, Pair.abi, 'name')) === R.swap.lp.name, pair);
  const q = await rd(R.swap.router, Router.abi, 'getAmountsOut', [parseEther('1'), [R.swap.woys, tok]]);
  const t0 = await rd(tok, S.abi, 'balanceOf', [U.account.address]);
  await wr(U, R.swap.router, Router.abi, 'swapExactETHForTokens', [q[1], [R.swap.woys, tok], U.account.address, d], parseEther('1'));
  check('a swap of OYS for the token pays exactly the router quote', (await rd(tok, S.abi, 'balanceOf', [U.account.address])) - t0 === q[1], `${Number(q[1]) / 1e18} FIRST for 1 OYS`);
  await wr(U, tok, S.abi, 'approve', [R.swap.router, q[1]]);
  await wr(U, R.swap.router, Router.abi, 'swapExactTokensForETH', [q[1], 0n, [tok, R.swap.woys], U.account.address, d]);
  await wr(W, R.swap.router, Router.abi, 'addLiquidityETH', [tok, parseEther('10'), 0n, 0n, W.account.address, d], parseEther('1'));
  const feeLp = await rd(pair, Pair.abi, 'balanceOf', [TIMELOCK]);
  check('the protocol fee reaches the Treasury timelock as pool tokens', feeLp > 0n, `${feeLp} wei of OYS-LP`);
  const lpMine = await rd(pair, Pair.abi, 'balanceOf', [W.account.address]);
  await wr(W, pair, Pair.abi, 'approve', [R.swap.router, lpMine]);
  await wr(W, R.swap.router, Router.abi, 'removeLiquidityETH', [tok, lpMine, 0n, 0n, W.account.address, d]);
  check('the liquidity provider can withdraw everything', (await rd(pair, Pair.abi, 'balanceOf', [W.account.address])) === 0n);

  const coll = await deploy(W, NFT, ['First Shells', 'SHELL', 0n, W.account.address, 500n, W.account.address, '', '']);
  await wr(W, coll, NFT.abi, 'mint', [U.account.address, 'data:application/json,{}'], 0n, 1_000_000n);
  await wr(U, R.market.address, M.abi, 'list', [coll, 1n, parseEther('10'), 0n]);
  check('a listing without the approval of that NFT is not for sale yet', (await rd(R.market.address, M.abi, 'isLive', [coll, 1n])) === false);
  await wr(U, coll, NFT.abi, 'approve', [R.market.address, 1n]);
  const [tl0, cr0, s0] = await Promise.all([C.pub.getBalance({ address: TIMELOCK }), C.pub.getBalance({ address: W.account.address }), C.pub.getBalance({ address: U.account.address })]);
  await wr(B, R.market.address, M.abi, 'buy', [coll, 1n], parseEther('10'));
  const [tl1, cr1, s1] = await Promise.all([C.pub.getBalance({ address: TIMELOCK }), C.pub.getBalance({ address: W.account.address }), C.pub.getBalance({ address: U.account.address })]);
  check('an NFT sale: the buyer owns the NFT; 2% to the Treasury timelock, 5% royalty to the creator, 93% to the seller',
    getAddress(await rd(coll, NFT.abi, 'ownerOf', [1n])) === getAddress(B.account.address) && tl1 - tl0 === parseEther('0.2') && cr1 - cr0 === parseEther('0.5') && s1 - s0 === parseEther('9.3'),
    `${Number(tl1 - tl0) / 1e18} / ${Number(cr1 - cr0) / 1e18} / ${Number(s1 - s0) / 1e18} OYS`);
  check('the market keeps nothing', (await C.pub.getBalance({ address: R.market.address })) === 0n);
  const chk2 = node(['contracts/scripts/check-defi.mjs', '--network', 'mainnet', '--rpc', C.url, '--registry', regFile]);
  check('independent checker still passes after use (pool created by a user included)', chk2.status === 0, chk2.stdout.trim().split('\n').pop());
} finally {
  await C.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length}`);
fs.mkdirSync(path.join(HERE, '..', 'results'), { recursive: true });
fs.writeFileSync(path.join(HERE, '..', 'results', 'mainnet-defi-rehearsal.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2) + '\n');
process.exit(passed === results.length ? 0 : 1);
