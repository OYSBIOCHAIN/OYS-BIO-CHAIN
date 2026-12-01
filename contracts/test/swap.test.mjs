// The OysBio DEX AMM (contracts/vendor/uniswap-v2: Uniswap V2 with the LP name, WOYS and the init code hash changed)
// on a local OysBio chain: wrapping, pair creation at the CREATE2 address the router computes, liquidity, every swap
// path the app uses, the 0.30% fee, slippage and deadline guards, the protocol fee switch and LP permits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getContractAddress, keccak256, encodePacked, parseEther, maxUint256, hexToSignature } from 'viem';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const VENDOR = path.join(HERE, '..', 'vendor', 'uniswap-v2');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(VENDOR, `${n}.json`), 'utf8'));
const PROV = JSON.parse(fs.readFileSync(path.join(VENDOR, 'PROVENANCE.json'), 'utf8'));
const results = { startedAt: new Date().toISOString(), checks: {}, gas: {} };
const GAS = 500_000n;

let C, W, U, F;
const S = art('SimpleToken');
const [WOYS, Factory, Pair, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Pair', 'UniswapV2Router02'].map(ven);
const A = {};

async function deploy(a, args = [], wallet = W) {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', 'deploy');
  return r.contractAddress;
}
async function write(address, abi, functionName, args = [], { wallet = W, value = 0n, gas = GAS } = {}) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, value, gas });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', functionName);
  return r;
}
async function reverts(address, abi, functionName, args, reason, { wallet = W, value = 0n } = {}) {
  await assert.rejects(C.pub.simulateContract({ account: wallet.account, address, abi, functionName, args, value }), (e) => {
    assert.match(String(e.shortMessage || e.message) + String(e.details || ''), new RegExp(reason));
    return true;
  });
}
const read = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
const deadline = async (s = 3600n) => (await C.pub.getBlock()).timestamp + s;
const outFor = (amountIn, rIn, rOut) => (amountIn * 997n * rOut) / (rIn * 1000n + amountIn * 997n);

before(async () => {
  C = await startChain({ port: 32860, accounts: 3 });
  [W, U, F] = C.wallets;
  A.woys = await deploy(WOYS);
  A.factory = await deploy(Factory, [W.account.address]);
  A.router = await deploy(Router, [A.factory, A.woys]);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.eth = await deploy(S, ['Test ETH', 'tETH']);
  for (const t of [A.usd, A.eth]) await write(t, S.abi, 'approve', [A.router, maxUint256]);
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'swap.json'), JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  if (C) await C.stop();
});

test('WOYS wraps and unwraps the native coin one to one and is named Wrapped OYS', async () => {
  assert.equal(await read(A.woys, WOYS.abi, 'name'), 'Wrapped OYS');
  assert.equal(await read(A.woys, WOYS.abi, 'symbol'), 'WOYS');
  assert.equal(await read(A.woys, WOYS.abi, 'decimals'), 18);
  await write(A.woys, WOYS.abi, 'deposit', [], { wallet: U, value: parseEther('3') });
  assert.equal(await read(A.woys, WOYS.abi, 'balanceOf', [U.account.address]), parseEther('3'));
  const before = await C.pub.getBalance({ address: U.account.address });
  const r = await write(A.woys, WOYS.abi, 'withdraw', [parseEther('3')], { wallet: U });
  const after = await C.pub.getBalance({ address: U.account.address });
  assert.equal(after - before + r.gasUsed * r.effectiveGasPrice, parseEther('3'));
  assert.equal(await read(A.woys, WOYS.abi, 'totalSupply'), 0n);
  results.checks.woys = 'ok';
});

test('the router finds the pairs the factory creates (init code hash = hash of the edited pair) and LP tokens are OysBio LP', async () => {
  assert.equal(keccak256(Pair.bytecode), PROV.initCodeHash);
  const d = await deadline();
  const r = await write(A.router, Router.abi, 'addLiquidityETH', [A.usd, parseEther('30000'), 0n, 0n, W.account.address, d], { value: parseEther('100000'), gas: 4_000_000n });
  results.gas.addLiquidityETHNewPair = r.gasUsed;
  await write(A.router, Router.abi, 'addLiquidity', [A.eth, A.usd, parseEther('10'), parseEther('30000'), 0n, 0n, W.account.address, d], { gas: 4_000_000n });
  for (const [x, y] of [[A.usd, A.woys], [A.eth, A.usd]]) {
    const pair = await read(A.factory, Factory.abi, 'getPair', [x, y]);
    const [t0, t1] = x.toLowerCase() < y.toLowerCase() ? [x, y] : [y, x];
    const predicted = getContractAddress({ opcode: 'CREATE2', from: A.factory, salt: keccak256(encodePacked(['address', 'address'], [t0, t1])), bytecode: Pair.bytecode });
    assert.equal(pair.toLowerCase(), predicted.toLowerCase());
    assert.equal(await read(pair, Pair.abi, 'name'), 'OysBio DeFi LP');
    assert.equal(await read(pair, Pair.abi, 'symbol'), 'OYS-LP');
  }
  assert.equal(await read(A.factory, Factory.abi, 'allPairsLength'), 2n);
  A.pairUsdOys = await read(A.factory, Factory.abi, 'getPair', [A.usd, A.woys]);
  A.pairEthUsd = await read(A.factory, Factory.abi, 'getPair', [A.eth, A.usd]);
  results.checks.pairs = { usdOys: A.pairUsdOys, ethUsd: A.pairEthUsd };
});

test('swaps: OYS to token, token to OYS, token to token and a two-hop route all pay exactly the quote after the 0.30% fee', async () => {
  const d = await deadline();
  const [r0, r1] = await read(A.pairUsdOys, Pair.abi, 'getReserves');
  const usdIsToken0 = A.usd.toLowerCase() < A.woys.toLowerCase();
  const [rUsd, rOys] = usdIsToken0 ? [r0, r1] : [r1, r0];
  const q = await read(A.router, Router.abi, 'getAmountsOut', [parseEther('1000'), [A.woys, A.usd]]);
  assert.equal(q[1], outFor(parseEther('1000'), rOys, rUsd), 'quote = constant product with the 0.30% fee');
  let before = await read(A.usd, S.abi, 'balanceOf', [U.account.address]);
  let r = await write(A.router, Router.abi, 'swapExactETHForTokens', [q[1], [A.woys, A.usd], U.account.address, d], { wallet: U, value: parseEther('1000') });
  results.gas.swapExactETHForTokens = r.gasUsed;
  assert.equal((await read(A.usd, S.abi, 'balanceOf', [U.account.address])) - before, q[1]);

  await write(A.usd, S.abi, 'approve', [A.router, maxUint256], { wallet: U });
  const q2 = await read(A.router, Router.abi, 'getAmountsOut', [parseEther('100'), [A.usd, A.woys]]);
  const oysBefore = await C.pub.getBalance({ address: U.account.address });
  r = await write(A.router, Router.abi, 'swapExactTokensForETH', [parseEther('100'), q2[1], [A.usd, A.woys], U.account.address, d], { wallet: U });
  results.gas.swapExactTokensForETH = r.gasUsed;
  assert.equal((await C.pub.getBalance({ address: U.account.address })) - oysBefore + r.gasUsed * r.effectiveGasPrice, q2[1]);

  const q3 = await read(A.router, Router.abi, 'getAmountsOut', [parseEther('50'), [A.usd, A.eth]]);
  before = await read(A.eth, S.abi, 'balanceOf', [U.account.address]);
  r = await write(A.router, Router.abi, 'swapExactTokensForTokens', [parseEther('50'), q3[1], [A.usd, A.eth], U.account.address, d], { wallet: U });
  results.gas.swapExactTokensForTokens = r.gasUsed;
  assert.equal((await read(A.eth, S.abi, 'balanceOf', [U.account.address])) - before, q3[1]);

  // OYS -> tUSD -> tETH: the route the app takes when no direct pair exists
  const q4 = await read(A.router, Router.abi, 'getAmountsOut', [parseEther('500'), [A.woys, A.usd, A.eth]]);
  before = await read(A.eth, S.abi, 'balanceOf', [U.account.address]);
  r = await write(A.router, Router.abi, 'swapExactETHForTokens', [q4[2], [A.woys, A.usd, A.eth], U.account.address, d], { wallet: U, value: parseEther('500') });
  results.gas.swapTwoHop = r.gasUsed;
  assert.equal((await read(A.eth, S.abi, 'balanceOf', [U.account.address])) - before, q4[2]);

  // exact output: buy exactly 0.01 tETH with OYS, the rest of the OYS comes back
  const need = await read(A.router, Router.abi, 'getAmountsIn', [parseEther('0.01'), [A.woys, A.usd, A.eth]]);
  before = await read(A.eth, S.abi, 'balanceOf', [U.account.address]);
  const coinBefore = await C.pub.getBalance({ address: U.account.address });
  r = await write(A.router, Router.abi, 'swapETHForExactTokens', [parseEther('0.01'), [A.woys, A.usd, A.eth], U.account.address, d], { wallet: U, value: need[0] + parseEther('5') });
  assert.equal((await read(A.eth, S.abi, 'balanceOf', [U.account.address])) - before, parseEther('0.01'));
  assert.equal(coinBefore - (await C.pub.getBalance({ address: U.account.address })) - r.gasUsed * r.effectiveGasPrice, need[0], 'only the needed OYS was taken');
  results.checks.swaps = 'ok';
});

test('the constant product never falls and the pool keeps the fees', async () => {
  const [a0, b0] = await read(A.pairEthUsd, Pair.abi, 'getReserves');
  const d = await deadline();
  for (let i = 0; i < 4; i++) {
    await write(A.router, Router.abi, 'swapExactTokensForTokens', [parseEther('200'), 0n, [A.usd, A.eth], W.account.address, d]);
    const out = await read(A.eth, S.abi, 'balanceOf', [W.account.address]);
    await write(A.router, Router.abi, 'swapExactTokensForTokens', [out / 1000n, 0n, [A.eth, A.usd], W.account.address, d]);
  }
  const [a1, b1] = await read(A.pairEthUsd, Pair.abi, 'getReserves');
  assert.ok(a1 * b1 > a0 * b0, 'k grew from the fees');
});

test('guards: minimum received, expired deadline, identical tokens, no pair', async () => {
  const d = await deadline();
  const q = await read(A.router, Router.abi, 'getAmountsOut', [parseEther('10'), [A.woys, A.usd]]);
  await reverts(A.router, Router.abi, 'swapExactETHForTokens', [q[1] + 1n, [A.woys, A.usd], U.account.address, d], 'INSUFFICIENT_OUTPUT_AMOUNT', { wallet: U, value: parseEther('10') });
  const past = (await C.pub.getBlock()).timestamp - 1n;
  await reverts(A.router, Router.abi, 'swapExactETHForTokens', [0n, [A.woys, A.usd], U.account.address, past], 'EXPIRED', { wallet: U, value: parseEther('10') });
  await reverts(A.factory, Factory.abi, 'createPair', [A.usd, A.usd], 'IDENTICAL_ADDRESSES');
  const lone = await deploy(S, ['Lonely', 'LNY']);
  await assert.rejects(read(A.router, Router.abi, 'getAmountsOut', [parseEther('1'), [lone, A.usd]]));
  results.checks.guards = 'ok';
});

test('protocol fee: only the fee setter can switch it on; then the fee address earns LP tokens (1/6 of the fee)', async () => {
  await reverts(A.factory, Factory.abi, 'setFeeTo', [U.account.address], 'FORBIDDEN', { wallet: U });
  await reverts(A.factory, Factory.abi, 'setFeeToSetter', [U.account.address], 'FORBIDDEN', { wallet: U });
  await write(A.factory, Factory.abi, 'setFeeTo', [F.account.address]);
  const d = await deadline();
  // the fee is minted on the next liquidity event after trading
  await write(A.router, Router.abi, 'addLiquidity', [A.eth, A.usd, parseEther('1'), parseEther('3000'), 0n, 0n, W.account.address, d]);
  for (let i = 0; i < 3; i++) await write(A.router, Router.abi, 'swapExactTokensForTokens', [parseEther('500'), 0n, [A.usd, A.eth], W.account.address, d]);
  await write(A.router, Router.abi, 'addLiquidity', [A.eth, A.usd, parseEther('1'), parseEther('3000'), 0n, 0n, W.account.address, d]);
  const fee = await read(A.pairEthUsd, Pair.abi, 'balanceOf', [F.account.address]);
  assert.ok(fee > 0n, 'fee address holds LP tokens');
  await write(A.factory, Factory.abi, 'setFeeTo', ['0x0000000000000000000000000000000000000000']);
  results.checks.protocolFee = { lpMinted: fee };
});

test('remove liquidity with an LP permit signed for "OysBio DeFi LP" (EIP-2612 on the pair)', async () => {
  const lp = await read(A.pairEthUsd, Pair.abi, 'balanceOf', [W.account.address]);
  const nonce = await read(A.pairEthUsd, Pair.abi, 'nonces', [W.account.address]);
  const d = await deadline();
  const sig = await W.signTypedData({
    domain: { name: 'OysBio DeFi LP', version: '1', chainId: C.chain.id, verifyingContract: A.pairEthUsd },
    types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] },
    primaryType: 'Permit',
    message: { owner: W.account.address, spender: A.router, value: lp, nonce, deadline: d },
  });
  const { v, r, s } = hexToSignature(sig);
  const ethBefore = await read(A.eth, S.abi, 'balanceOf', [W.account.address]);
  await write(A.router, Router.abi, 'removeLiquidityWithPermit', [A.eth, A.usd, lp, 0n, 0n, W.account.address, d, false, Number(v), r, s]);
  assert.equal(await read(A.pairEthUsd, Pair.abi, 'balanceOf', [W.account.address]), 0n);
  assert.ok((await read(A.eth, S.abi, 'balanceOf', [W.account.address])) > ethBefore);
  assert.ok((await read(A.pairEthUsd, Pair.abi, 'totalSupply')) >= 1000n, 'the locked minimum liquidity stays');
  results.checks.permit = 'ok';
});

test('remove OYS liquidity: the coin comes back unwrapped', async () => {
  const lp = await read(A.pairUsdOys, Pair.abi, 'balanceOf', [W.account.address]);
  await write(A.pairUsdOys, Pair.abi, 'approve', [A.router, lp]);
  const before = await C.pub.getBalance({ address: W.account.address });
  const r = await write(A.router, Router.abi, 'removeLiquidityETH', [A.usd, lp / 2n, 0n, 0n, W.account.address, await deadline()]);
  assert.ok((await C.pub.getBalance({ address: W.account.address })) + r.gasUsed * r.effectiveGasPrice > before);
  assert.equal(await read(A.woys, WOYS.abi, 'balanceOf', [A.router]), 0n, 'the router keeps no WOYS');
  assert.equal(await C.pub.getBalance({ address: A.router }), 0n, 'the router keeps no coin');
  results.checks.removeEth = 'ok';
});
