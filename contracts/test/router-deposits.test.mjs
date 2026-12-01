// OysBioRouterDeposits (contracts/src/intents/OysBioRouterDeposits.sol) on a local OysBio chain with the OysBio DEX
// itself (contracts/vendor/uniswap-v2), a stand-in for the synthetic warp route (Hyperlane 12.3.0 HypERC20 behaviour)
// and stand-ins for the privacy pool: one-time deposit addresses that swap through the pools, with no liquidity of
// anyone's own, and deliver as their terms say (pay, bridge, shield), or refund. After every execute the deposit
// address holds nothing and has no router allowance left.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseEther, maxUint256, pad, decodeEventLog, encodeFunctionData, zeroAddress } from 'viem';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const VENDOR = path.join(HERE, '..', 'vendor', 'uniswap-v2');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(VENDOR, `${n}.json`), 'utf8'));
const results = { startedAt: new Date().toISOString(), checks: {}, gas: {} };
const GAS = 3_000_000n;
const DOMAIN = 11155111;
const NATIVE = zeroAddress;
const ZERO32 = pad('0x0', { size: 32 });

const [WOYS, Factory, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Router02'].map(ven);
const RD = art('OysBioRouterDeposits');
const RA = art('RouterDepositAccount');
const Warp = art('MockWarpRoute');
const S = art('SimpleToken');
const FOT = art('FeeOnTransferToken');
const SP = art('MockShieldPool');
const SE = art('MockShieldEntrypoint');
const CB = art('CallbackRecipient');
const REJ = art('RejectingRecipient');
const ERC20 = S.abi;

let C, W, U, F, X;
const A = {};

async function deploy(a, args = [], wallet = W) {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, gas: 8_000_000n });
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
async function reverts(address, abi, functionName, args, reason, { wallet = X, value = 0n } = {}) {
  await assert.rejects(C.pub.simulateContract({ account: wallet.account, address, abi, functionName, args, value }), (e) => {
    assert.match(String(e.shortMessage || e.message) + String(e.details || '') + String(e.metaMessages || ''), new RegExp(reason));
    return true;
  });
}
const read = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
const now = async () => (await C.pub.getBlock()).timestamp;
const pay = async (wallet, to, value) => C.pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to, value }) });
const give = (token, to, amount, wallet = U) => write(token, ERC20, 'transfer', [to, amount], { wallet });
const bal = (token, who) => (token === NATIVE ? C.pub.getBalance({ address: who }) : read(token, ERC20, 'balanceOf', [who]));
const quoteOut = async (amountIn, p) => (await read(A.router, Router.abi, 'getAmountsOut', [amountIn, p])).at(-1);
const addressOf = (t) => read(A.rd, RD.abi, 'addressOf', [t]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function terms(over = {}) {
  return {
    tokenIn: NATIVE, minAmountIn: 0n, tokenOut: NATIVE, minAmountOut: 0n, action: 0, to: F.account.address, destination: 0,
    remoteRecipient: ZERO32, precommitment: 0n, refundTo: U.account.address, deadline: (await now()) + 3600n,
    quoteId: '0x' + crypto.randomBytes(32).toString('hex'), ...over,
  };
}
// the deposit address holds nothing of any token and no router allowance
async function empty(dep, label) {
  assert.equal(await C.pub.getBalance({ address: dep }), 0n, `${label}: coin left`);
  for (const t of [A.usd, A.fot, A.warp, A.woys]) {
    assert.equal(await bal(t, dep), 0n, `${label}: token ${t} left`);
    assert.equal(await read(t, ERC20, 'allowance', [dep, A.router]), 0n, `${label}: router allowance of ${t} left`);
  }
}
const logsOf = (r, abi, address) => r.logs.filter((l) => l.address.toLowerCase() === address.toLowerCase())
  .map((l) => { try { return decodeEventLog({ abi, data: l.data, topics: l.topics }); } catch { return null; } }).filter(Boolean);
const gasCost = (r) => r.gasUsed * r.effectiveGasPrice;

before(async () => {
  C = await startChain({ port: 32950, accounts: 4 });
  [W, U, F, X] = C.wallets;
  A.woys = await deploy(WOYS);
  A.factory = await deploy(Factory, [W.account.address]);
  A.router = await deploy(Router, [A.factory, A.woys]);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.fot = await deploy(FOT);
  A.warp = await deploy(Warp, [DOMAIN]);
  await write(A.warp, Warp.abi, 'mint', [W.account.address, parseEther('100')]);
  for (const t of [A.usd, A.fot, A.warp]) await write(t, ERC20, 'approve', [A.router, maxUint256]);
  const d = (await now()) + 3600n;
  // testnet-like prices: 1 bridged ETH = 10,000 OYS, 1 OYS = 0.30 USD
  await write(A.router, Router.abi, 'addLiquidityETH', [A.warp, parseEther('10'), 0n, 0n, W.account.address, d], { value: parseEther('100000'), gas: 5_000_000n });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.usd, parseEther('30000'), 0n, 0n, W.account.address, d], { value: parseEther('100000'), gas: 5_000_000n });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.fot, parseEther('10000'), 0n, 0n, W.account.address, d], { value: parseEther('10000'), gas: 5_000_000n });
  await give(A.usd, U.account.address, parseEther('20000'), W);
  await give(A.fot, U.account.address, parseEther('1000'), W);
  A.pool = await deploy(SP);
  A.entry = await deploy(SE, [A.pool, parseEther('0.01')]);
  A.rd = await deploy(RD, [A.router, A.entry, A.pool]);
  assert.equal((await read(A.rd, RD.abi, 'wrappedNative')).toLowerCase(), A.woys.toLowerCase());
});

after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'router-deposits.json'), JSON.stringify({ ...results, finishedAt: new Date().toISOString() }, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
  if (C) await C.stop();
});

test('pay: tUSD in, the coin out to the recipient at the pools\' price, at or above the minimum; nothing stays; the caller only pays gas', async () => {
  const amountIn = parseEther('300');
  const p = [A.usd, A.woys];
  const expected = await quoteOut(amountIn, p);
  const t = await terms({ tokenIn: A.usd, minAmountIn: amountIn, minAmountOut: (expected * 99n) / 100n });
  const dep = await addressOf(t);
  await give(A.usd, dep, amountIn);
  const f0 = await bal(NATIVE, F.account.address);
  const x0 = await bal(NATIVE, X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X });
  assert.equal((await bal(NATIVE, F.account.address)) - f0, expected, 'the recipient got the pools\' amount');
  assert.equal(x0 - (await bal(NATIVE, X.account.address)), gasCost(r), 'the caller paid gas and nothing else');
  await empty(dep, 'pay');
  const ev = logsOf(r, RA.abi, dep).find((e) => e.eventName === 'Executed');
  assert.equal(ev.args.amountIn, amountIn);
  assert.equal(ev.args.amountOut, expected);
  assert.equal(await read(dep, RA.abi, 'done'), true);
  await reverts(A.rd, RD.abi, 'execute', [t, p], 'already executed');
  results.gas.payTokenToCoin = r.gasUsed;
  results.checks.pay = true;
});

test('pay: the coin in, a token out straight to the recipient; two pools in one path', async () => {
  const amountIn = parseEther('1000');
  const p = [A.woys, A.usd];
  const expected = await quoteOut(amountIn, p);
  const t = await terms({ tokenIn: NATIVE, minAmountIn: amountIn, tokenOut: A.usd, minAmountOut: expected });
  const dep = await addressOf(t);
  await pay(U, dep, amountIn);
  const f0 = await bal(A.usd, F.account.address);
  await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X });
  assert.equal((await bal(A.usd, F.account.address)) - f0, expected);
  await empty(dep, 'coin in');
  // tUSD -> OYS -> bridged ETH, paid out on this chain
  const a2 = parseEther('3000');
  const p2 = [A.usd, A.woys, A.warp];
  const e2 = await quoteOut(a2, p2);
  const t2 = await terms({ tokenIn: A.usd, minAmountIn: a2, tokenOut: A.warp, minAmountOut: e2 });
  const dep2 = await addressOf(t2);
  await give(A.usd, dep2, a2);
  const w0 = await bal(A.warp, F.account.address);
  await write(A.rd, RD.abi, 'execute', [t2, p2], { wallet: X });
  assert.equal((await bal(A.warp, F.account.address)) - w0, e2);
  await empty(dep2, 'two pools');
  results.checks.payTwoPools = true;
});

test('bridge: the coin in, the bridged token sent through its route; the fee from msg.value, the rest back to the caller', async () => {
  await write(A.warp, Warp.abi, 'setFees', [parseEther('0.01'), 0n, 0n, NATIVE]);
  const amountIn = parseEther('2000');
  const p = [A.woys, A.warp];
  const expected = await quoteOut(amountIn, p);
  const recipient = pad(F.account.address, { size: 32 });
  const t = await terms({ tokenIn: NATIVE, minAmountIn: amountIn, tokenOut: A.warp, minAmountOut: expected, action: 1, to: NATIVE, destination: DOMAIN, remoteRecipient: recipient });
  const dep = await addressOf(t);
  await pay(U, dep, amountIn);
  await reverts(A.rd, RD.abi, 'execute', [t, p], 'bridge fee not covered', { value: parseEther('0.001') });
  await write(A.warp, Warp.abi, 'setFees', [parseEther('0.01'), 1n, 0n, NATIVE]);
  await reverts(A.rd, RD.abi, 'execute', [t, p], 'route charges a token fee', { value: parseEther('0.05') });
  await write(A.warp, Warp.abi, 'setFees', [parseEther('0.01'), 0n, 0n, NATIVE]);
  await write(A.warp, Warp.abi, 'setNotSynthetic', [true]);
  await reverts(A.rd, RD.abi, 'execute', [t, p], 'route is not synthetic', { value: parseEther('0.05') });
  await write(A.warp, Warp.abi, 'setNotSynthetic', [false]);
  const x0 = await bal(NATIVE, X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X, value: parseEther('0.05') });
  assert.equal(x0 - (await bal(NATIVE, X.account.address)), gasCost(r) + parseEther('0.01'), 'only the quoted fee was kept');
  const sent = logsOf(r, Warp.abi, A.warp).find((e) => e.eventName === 'SentTransferRemote');
  assert.equal(sent.args.amountOrId, expected);
  assert.equal(sent.args.recipient.toLowerCase(), recipient.toLowerCase());
  assert.equal(sent.args.destination, DOMAIN);
  assert.equal(await read(A.warp, Warp.abi, 'lastValue'), parseEther('0.01'));
  const ev = logsOf(r, RA.abi, dep).find((e) => e.eventName === 'Executed');
  assert.notEqual(ev.args.messageId, ZERO32);
  await empty(dep, 'bridge');
  assert.equal(await C.pub.getBalance({ address: A.rd }), 0n, 'the factory kept nothing');
  results.gas.bridgeCoin = r.gasUsed;
  results.checks.bridge = true;
});

test('shield: tUSD in, the coin into the privacy pool with the precommitment; the deposit address is the depositor and ragequit pays the refund address', async () => {
  const amountIn = parseEther('150');
  const p = [A.usd, A.woys];
  const expected = await quoteOut(amountIn, p);
  const t = await terms({ tokenIn: A.usd, minAmountIn: amountIn, minAmountOut: expected, action: 2, to: NATIVE, precommitment: 777n });
  const dep = await addressOf(t);
  await give(A.usd, dep, amountIn);
  await write(A.rd, RD.abi, 'deploy', [t], { wallet: X });
  await reverts(dep, RA.abi, 'ragequit', [t, { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [0n, 0n, 0n, 1n] }], 'nothing shielded here');
  const r = await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X });
  const label = await read(A.pool, SP.abi, 'nonce');
  assert.equal((await read(A.pool, SP.abi, 'depositors', [label])).toLowerCase(), dep.toLowerCase());
  assert.equal(await read(A.pool, SP.abi, 'values', [label]), expected);
  assert.equal(await read(A.pool, SP.abi, 'precommitments', [label]), 777n);
  assert.ok(logsOf(r, RA.abi, dep).some((e) => e.eventName === 'Shielded' && e.args.amount === expected));
  await empty(dep, 'shield');
  // the precommitment is used: the same terms can never shield twice
  const u0 = await bal(NATIVE, U.account.address);
  await write(dep, RA.abi, 'ragequit', [t, { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [0n, 0n, expected, label] }], { wallet: X });
  assert.equal((await bal(NATIVE, U.account.address)) - u0, expected, 'the refund address got the deposit back');
  await empty(dep, 'after ragequit');
  results.checks.shield = true;
});

test('shield into a token pool (bridged ETH, as on the mainnet): the same token straight in, or another token swapped first; only the pool\'s token is taken; ragequit pays the token back', async () => {
  const TP = art('MockTokenShieldPool');
  const TE = art('MockTokenShieldEntrypoint');
  const pool = await deploy(TP, [A.warp]);
  const entry = await deploy(TE, [pool, parseEther('0.001')]);
  const rd = await deploy(RD, [A.router, entry, pool]);
  const addr = (t) => read(rd, RD.abi, 'addressOf', [t]);
  const sig = (value, label) => ({ pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [0n, 0n, value, label] });
  // 1. bridged ETH arrives as it is (from the bridge) and goes into the pool unchanged
  const amount = parseEther('0.5');
  const t = await terms({ tokenIn: A.warp, minAmountIn: amount, tokenOut: A.warp, minAmountOut: amount, action: 2, to: NATIVE, precommitment: 4242n });
  const dep = await addr(t);
  await give(A.warp, dep, amount, W);
  const r = await write(rd, RD.abi, 'execute', [t, []], { wallet: X });
  let label = await read(pool, TP.abi, 'nonce');
  assert.equal((await read(pool, TP.abi, 'depositors', [label])).toLowerCase(), dep.toLowerCase(), 'the deposit address is the depositor');
  assert.equal(await read(pool, TP.abi, 'values', [label]), amount);
  assert.equal(await read(pool, TP.abi, 'precommitments', [label]), 4242n);
  assert.equal(await bal(A.warp, pool), amount, 'the pool holds the token');
  assert.equal(await read(A.warp, ERC20, 'allowance', [dep, entry]), 0n, 'nothing stays approved to the entrypoint');
  assert.ok(logsOf(r, RA.abi, dep).some((e) => e.eventName === 'Shielded' && e.args.amount === amount));
  await empty(dep, 'token shield');
  const u0 = await bal(A.warp, U.account.address);
  await write(dep, RA.abi, 'ragequit', [t, sig(amount, label)], { wallet: X });
  assert.equal((await bal(A.warp, U.account.address)) - u0, amount, 'ragequit paid the token to the refund address');
  await empty(dep, 'token ragequit');
  // 2. the coin in, swapped to bridged ETH, then shielded
  const coin = parseEther('3000');
  const p = [A.woys, A.warp];
  const expected = await quoteOut(coin, p);
  const t2 = await terms({ tokenIn: NATIVE, minAmountIn: coin, tokenOut: A.warp, minAmountOut: expected, action: 2, to: NATIVE, precommitment: 4343n });
  const dep2 = await addr(t2);
  await pay(U, dep2, coin);
  await write(rd, RD.abi, 'execute', [t2, p], { wallet: X });
  label = await read(pool, TP.abi, 'nonce');
  assert.equal(await read(pool, TP.abi, 'values', [label]), expected);
  await empty(dep2, 'swap then token shield');
  // 3. only the pool's own token: the coin or another token is refused before anything moves
  for (const out of [NATIVE, A.usd]) {
    const bad = await terms({ tokenIn: A.warp, minAmountIn: 1n, tokenOut: out, minAmountOut: 1n, action: 2, to: NATIVE, precommitment: 99n });
    const d = await addr(bad);
    await give(A.warp, d, 1n, W);
    await reverts(rd, RD.abi, 'execute', [bad, out === NATIVE ? [A.warp, A.woys] : [A.warp, A.woys, A.usd]], 'bad shield');
  }
  // 4. and the other way round: a pool of the coin takes no token
  const t4 = await terms({ tokenIn: A.warp, minAmountIn: 1n, tokenOut: A.warp, minAmountOut: 1n, action: 2, to: NATIVE, precommitment: 98n });
  await give(A.warp, await addressOf(t4), 1n, W);
  await reverts(A.rd, RD.abi, 'execute', [t4, []], 'bad shield');
  results.checks.shieldTokenPool = true;
});

test('the same token in and out: no swap, no path; a path is refused', async () => {
  const amountIn = parseEther('5');
  const t = await terms({ tokenIn: NATIVE, minAmountIn: amountIn, tokenOut: NATIVE, minAmountOut: amountIn });
  const dep = await addressOf(t);
  await pay(U, dep, amountIn);
  await reverts(A.rd, RD.abi, 'execute', [t, [A.woys, A.usd]], 'no swap for the same token');
  const f0 = await bal(NATIVE, F.account.address);
  await write(A.rd, RD.abi, 'execute', [t, []], { wallet: X });
  assert.equal((await bal(NATIVE, F.account.address)) - f0, amountIn);
  await empty(dep, 'same coin');
  const t2 = await terms({ tokenIn: A.usd, minAmountIn: amountIn, tokenOut: A.usd, minAmountOut: amountIn });
  const dep2 = await addressOf(t2);
  await give(A.usd, dep2, amountIn);
  const g0 = await bal(A.usd, F.account.address);
  await write(A.rd, RD.abi, 'execute', [t2, []], { wallet: X });
  assert.equal((await bal(A.usd, F.account.address)) - g0, amountIn);
  await empty(dep2, 'same token');
  results.checks.sameToken = true;
});

test('guards: the terms, the deadline, the minimum in, the ends of the path, the minimum out against the pools at execution', async () => {
  const amountIn = parseEther('300');
  const p = [A.usd, A.woys];
  const expected = await quoteOut(amountIn, p);
  const t = await terms({ tokenIn: A.usd, minAmountIn: amountIn, minAmountOut: expected });
  const dep = await addressOf(t);
  await give(A.usd, dep, amountIn - 1n);
  await reverts(A.rd, RD.abi, 'execute', [t, p], 'deposit below the minimum');
  await give(A.usd, dep, 1n);
  await reverts(A.rd, RD.abi, 'execute', [t, [A.usd]], 'path too short');
  await reverts(A.rd, RD.abi, 'execute', [t, [A.warp, A.woys]], 'path must start at the token in');
  await reverts(A.rd, RD.abi, 'execute', [t, [A.usd, A.woys, A.warp]], 'path must end at the token out');
  // other terms are another address: through the factory they find nothing there, and this address refuses them
  await reverts(A.rd, RD.abi, 'execute', [{ ...t, minAmountOut: expected - 1n }, p], 'deposit below the minimum');
  await write(A.rd, RD.abi, 'deploy', [t], { wallet: X });
  await reverts(dep, RA.abi, 'execute', [{ ...t, minAmountOut: expected - 1n }, p], 'not the terms of this address');
  await reverts(dep, RA.abi, 'refund', [{ ...t, refundTo: X.account.address }], 'not the terms of this address');
  // someone moves the pool first: the swap can no longer reach the minimum, so nothing happens
  await write(A.router, Router.abi, 'swapExactTokensForETH', [parseEther('3000'), 0n, p, W.account.address, (await now()) + 600n]);
  await reverts(A.rd, RD.abi, 'execute', [t, p], 'INSUFFICIENT_OUTPUT_AMOUNT|below the minimum out');
  assert.equal(await bal(A.usd, dep), amountIn, 'the deposit is still there');
  assert.equal(await read(A.rd, RD.abi, 'execute', [t, p]).catch(() => 'reverted'), 'reverted');
  // and the pool moved back: it settles
  await write(A.router, Router.abi, 'swapExactETHForTokens', [0n, [A.woys, A.usd], W.account.address, (await now()) + 600n], { value: (await quoteOut(parseEther('3000'), p)) });
  if ((await quoteOut(amountIn, p)) >= expected) {
    await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X });
    await empty(dep, 'after the pool moved back');
  }
  // terms that can never be executed
  const bad = async (over, reason) => {
    const b = await terms({ tokenIn: A.usd, minAmountIn: 1n, ...over });
    const d = await addressOf(b);
    await give(A.usd, d, 1n);
    await reverts(A.rd, RD.abi, 'execute', [b, [A.usd, A.woys]], reason);
  };
  await bad({ refundTo: NATIVE }, 'no refund address');
  await bad({ to: NATIVE }, 'bad payout');
  await bad({ action: 1, to: NATIVE, destination: DOMAIN, remoteRecipient: ZERO32, tokenOut: A.warp }, 'bad bridge');
  await bad({ action: 1, to: NATIVE, destination: DOMAIN, remoteRecipient: pad(F.account.address, { size: 32 }), tokenOut: NATIVE }, 'bad bridge');
  await bad({ action: 2, to: NATIVE, tokenOut: A.warp, precommitment: 1n }, 'bad shield');
  await bad({ action: 2, to: NATIVE, precommitment: 0n }, 'bad shield');
  await bad({ action: 3 }, 'unknown action');
  await bad({ deadline: (await now()) - 1n }, 'expired');
  results.checks.guards = true;
});

test('refund: not before the deadline; then everything to the refund address; a stray coin never blocks a token refund', async () => {
  const amountIn = parseEther('40');
  const t = await terms({ tokenIn: A.usd, minAmountIn: amountIn, deadline: (await now()) + 3n });
  const dep = await addressOf(t);
  await give(A.usd, dep, amountIn);
  await reverts(A.rd, RD.abi, 'refund', [t], 'not refundable before the deadline');
  await sleep(4000);
  const u0 = await bal(A.usd, U.account.address);
  await write(A.rd, RD.abi, 'refund', [t], { wallet: X });
  assert.equal((await bal(A.usd, U.account.address)) - u0, amountIn);
  await empty(dep, 'refunded');
  await reverts(A.rd, RD.abi, 'execute', [t, [A.usd, A.woys]], 'expired');

  // a refund address that refuses the coin: one wei sent there by anyone must not block the token
  A.rej = await deploy(REJ);
  const t2 = await terms({ tokenIn: A.usd, minAmountIn: amountIn, refundTo: A.rej, deadline: (await now()) + 3n });
  const dep2 = await addressOf(t2);
  await give(A.usd, dep2, amountIn);
  await pay(X, dep2, 1n);
  await sleep(4000);
  const r = await write(A.rd, RD.abi, 'refund', [t2], { wallet: X });
  assert.equal(await bal(A.usd, A.rej), amountIn, 'the token reached the refund address');
  assert.equal(await C.pub.getBalance({ address: dep2 }), 1n, 'the coin it refuses stays');
  assert.ok(logsOf(r, RA.abi, dep2).some((e) => e.eventName === 'RefundSkipped'));

  // a deposit of the coin itself to a refund address that refuses it: the refund fails visibly
  const t3 = await terms({ tokenIn: NATIVE, minAmountIn: amountIn, refundTo: A.rej, deadline: (await now()) + 3n });
  const dep3 = await addressOf(t3);
  await pay(U, dep3, amountIn);
  await sleep(4000);
  await write(A.rd, RD.abi, 'deploy', [t3], { wallet: X });
  await reverts(A.rd, RD.abi, 'refund', [t3], 'refund failed');

  // after execute, anything sent later goes to the refund address at once
  const a4 = parseEther('30');
  const p = [A.usd, A.woys];
  const t4 = await terms({ tokenIn: A.usd, minAmountIn: a4, minAmountOut: 1n });
  const dep4 = await addressOf(t4);
  await give(A.usd, dep4, a4);
  await write(A.rd, RD.abi, 'execute', [t4, p], { wallet: X });
  await give(A.usd, dep4, parseEther('2'));
  await pay(X, dep4, parseEther('0.5'));
  const v0 = await bal(A.usd, U.account.address);
  const c0 = await bal(NATIVE, U.account.address);
  await write(dep4, RA.abi, 'refund', [t4], { wallet: X });
  assert.equal((await bal(A.usd, U.account.address)) - v0, parseEther('2'));
  assert.equal((await bal(NATIVE, U.account.address)) - c0, parseEther('0.5'));
  await empty(dep4, 'late arrivals');
  results.checks.refund = true;
});

test('a fee-on-transfer token in: what actually arrived is swapped', async () => {
  const sent = parseEther('100');
  const arrived = sent - sent / 100n;
  const p = [A.fot, A.woys];
  const t = await terms({ tokenIn: A.fot, minAmountIn: arrived, minAmountOut: 1n });
  const dep = await addressOf(t);
  await give(A.fot, dep, sent);
  assert.equal(await bal(A.fot, dep), arrived);
  const f0 = await bal(NATIVE, F.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X });
  const ev = logsOf(r, RA.abi, dep).find((e) => e.eventName === 'Executed');
  assert.equal(ev.args.amountIn, arrived);
  assert.equal((await bal(NATIVE, F.account.address)) - f0, ev.args.amountOut);
  await empty(dep, 'fee-on-transfer');
  results.checks.feeOnTransfer = true;
});

test('a recipient paid in the coin cannot call back into its deposit address, nor run it twice', async () => {
  const cb = await deploy(CB);
  const amountIn = parseEther('100');
  const p = [A.usd, A.woys];
  const t = await terms({ tokenIn: A.usd, minAmountIn: amountIn, minAmountOut: 1n, to: cb });
  const dep = await addressOf(t);
  await write(cb, CB.abi, 'arm', [dep, encodeFunctionData({ abi: RA.abi, functionName: 'refund', args: [t] })]);
  await give(A.usd, dep, amountIn);
  await write(A.rd, RD.abi, 'execute', [t, p], { wallet: X });
  assert.equal(await read(cb, CB.abi, 'called'), true);
  assert.equal(await read(cb, CB.abi, 'succeeded'), false, 'the refund during the payment was refused');
  assert.ok((await C.pub.getBalance({ address: cb })) > 0n, 'the payment itself arrived');
  await empty(dep, 'reentrancy refund');
  const cb2 = await deploy(CB);
  const t2 = await terms({ tokenIn: A.usd, minAmountIn: amountIn, minAmountOut: 1n, to: cb2 });
  const dep2 = await addressOf(t2);
  await write(cb2, CB.abi, 'arm', [A.rd, encodeFunctionData({ abi: RD.abi, functionName: 'execute', args: [t2, p] })]);
  await give(A.usd, dep2, amountIn);
  await write(A.rd, RD.abi, 'execute', [t2, p], { wallet: X });
  assert.equal(await read(cb2, CB.abi, 'succeeded'), false, 'a second execute from inside the payment was refused');
  await empty(dep2, 'reentrancy execute');
  results.checks.reentrancy = true;
});

test('the factory: addressOf is the deployed address, deploy is idempotent, and only the coin of the current call comes back', async () => {
  const t = await terms({ tokenIn: NATIVE, minAmountIn: parseEther('1'), tokenOut: A.warp, minAmountOut: 1n, action: 1, to: NATIVE, destination: DOMAIN, remoteRecipient: pad(F.account.address, { size: 32 }) });
  const dep = await addressOf(t);
  const r1 = await write(A.rd, RD.abi, 'deploy', [t], { wallet: X });
  assert.ok(logsOf(r1, RD.abi, A.rd).some((e) => e.eventName === 'AccountDeployed' && e.args.account.toLowerCase() === dep.toLowerCase()));
  const r2 = await write(A.rd, RD.abi, 'deploy', [t], { wallet: X });
  assert.equal(logsOf(r2, RD.abi, A.rd).filter((e) => e.eventName === 'AccountDeployed').length, 0);
  assert.equal(await read(dep, RA.abi, 'termsHash'), await read(A.rd, RD.abi, 'termsHashOf', [t]));
  // a coin sent to the factory by mistake stays there; the caller gets back only what is left of its own value
  await pay(W, A.rd, parseEther('1'));
  await pay(U, dep, parseEther('1'));
  const x0 = await bal(NATIVE, X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, [A.woys, A.warp]], { wallet: X, value: parseEther('0.05') });
  assert.equal(x0 - (await bal(NATIVE, X.account.address)), gasCost(r) + parseEther('0.01'));
  assert.equal(await C.pub.getBalance({ address: A.rd }), parseEther('1'), 'the stray coin was not handed out');
  await empty(dep, 'factory');
  results.checks.factory = true;
});
