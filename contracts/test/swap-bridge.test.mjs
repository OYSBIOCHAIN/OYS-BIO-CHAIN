// OysBioSwapBridge (smart routing of the OysBio bridge, OysBio Chain side) on a local OysBio chain, with the OysBio DEX
// itself (contracts/vendor/uniswap-v2) and a stand-in for the synthetic warp route that burns and quotes the way
// Hyperlane 12.3.0 HypERC20 does: the native coin and tokens in, one and two pools, a fee-on-transfer token, the bridge
// fee and its refund, every guard, reentrancy, and after every transfer the contract holds nothing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEther, maxUint256, pad, decodeEventLog, encodeFunctionData, zeroAddress } from 'viem';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const VENDOR = path.join(HERE, '..', 'vendor', 'uniswap-v2');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(VENDOR, `${n}.json`), 'utf8'));
const results = { startedAt: new Date().toISOString(), checks: {}, gas: {} };
const GAS = 1_500_000n;
const DOMAIN = 11155111;

const [WOYS, Factory, Router] = ['WOYS', 'UniswapV2Factory', 'UniswapV2Router02'].map(ven);
const SB = art('OysBioSwapBridge');
const Warp = art('MockWarpRoute');
const S = art('SimpleToken');
const FOT = art('FeeOnTransferToken');
const RNT = art('SwapBridgeReentrantToken');
const NRC = art('NoReceiveCaller');
const ERC20 = S.abi;

let C, W, U, F;
const A = {};

async function deploy(a, args = [], wallet = W) {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, gas: 6_000_000n });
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
async function reverts(address, abi, functionName, args, reason, { wallet = U, value = 0n } = {}) {
  await assert.rejects(C.pub.simulateContract({ account: wallet.account, address, abi, functionName, args, value }), (e) => {
    assert.match(String(e.shortMessage || e.message) + String(e.details || '') + String(e.metaMessages || ''), new RegExp(reason));
    return true;
  });
}
const read = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
const deadline = async (s = 3600n) => (await C.pub.getBlock()).timestamp + s;
const to32 = (a) => pad(a, { size: 32 });
const out = (amountIn, path) => read(A.router, Router.abi, 'getAmountsOut', [amountIn, path]).then((r) => r[r.length - 1]);

// the contract holds nothing between transfers: no token paid, no bridged token, no native coin, no router allowance
async function holdsNothing(label) {
  const sb = A.sb;
  assert.equal(await C.pub.getBalance({ address: sb }), 0n, `${label}: native coin left`);
  for (const t of [A.warp, A.woys, A.usd, A.fot, A.rnt]) {
    assert.equal(await read(t, ERC20, 'balanceOf', [sb]), 0n, `${label}: token ${t} left`);
    assert.equal(await read(t, ERC20, 'allowance', [sb, A.router]), 0n, `${label}: router allowance of ${t} left`);
  }
}
const sent = (r) => r.logs.filter((l) => l.address.toLowerCase() === A.warp.toLowerCase())
  .map((l) => { try { return decodeEventLog({ abi: Warp.abi, data: l.data, topics: l.topics }); } catch { return null; } })
  .filter((e) => e && e.eventName === 'SentTransferRemote');
const swapped = (r) => r.logs.filter((l) => l.address.toLowerCase() === A.sb.toLowerCase())
  .map((l) => decodeEventLog({ abi: SB.abi, data: l.data, topics: l.topics }));

before(async () => {
  C = await startChain({ port: 32880, accounts: 3 });
  [W, U, F] = C.wallets;
  A.woys = await deploy(WOYS);
  A.factory = await deploy(Factory, [W.account.address]);
  A.router = await deploy(Router, [A.factory, A.woys]);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.fot = await deploy(FOT);
  A.rnt = await deploy(RNT);
  A.warp = await deploy(Warp, [DOMAIN]);
  await write(A.warp, Warp.abi, 'mint', [W.account.address, parseEther('100')]);
  await write(A.rnt, RNT.abi, 'mint', [W.account.address, parseEther('100000')]);
  for (const t of [A.usd, A.fot, A.warp, A.rnt]) await write(t, ERC20, 'approve', [A.router, maxUint256]);
  const d = await deadline();
  // pools at testnet-like prices: 1 bridged ETH = 10,000 OYS, 1 OYS = 0.30 USD
  await write(A.router, Router.abi, 'addLiquidityETH', [A.warp, parseEther('10'), 0n, 0n, W.account.address, d], { value: parseEther('100000'), gas: 5_000_000n });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.usd, parseEther('30000'), 0n, 0n, W.account.address, d], { value: parseEther('100000'), gas: 5_000_000n });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.fot, parseEther('10000'), 0n, 0n, W.account.address, d], { value: parseEther('10000'), gas: 5_000_000n });
  await write(A.router, Router.abi, 'addLiquidityETH', [A.rnt, parseEther('10000'), 0n, 0n, W.account.address, d], { value: parseEther('10000'), gas: 5_000_000n });
  A.sb = await deploy(SB, [A.router, A.warp]);
  for (const t of [A.usd, A.fot]) await write(t, ERC20, 'transfer', [U.account.address, parseEther('5000')]);
  await write(A.rnt, ERC20, 'transfer', [U.account.address, parseEther('100')]);
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'swap-bridge.json'), JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  if (C) await C.stop();
});

test('constructor: reads the wrapped coin from the router and refuses a non-synthetic route or a non-contract', async () => {
  assert.equal((await read(A.sb, SB.abi, 'router')).toLowerCase(), A.router.toLowerCase());
  assert.equal((await read(A.sb, SB.abi, 'wrappedNative')).toLowerCase(), A.woys.toLowerCase());
  assert.equal((await read(A.sb, SB.abi, 'warp')).toLowerCase(), A.warp.toLowerCase());
  const other = await deploy(Warp, [DOMAIN]);
  await write(other, Warp.abi, 'setNotSynthetic', [true]);
  await assert.rejects(W.deployContract({ abi: SB.abi, bytecode: SB.bytecode, args: [A.router, other], gas: 3_000_000n }).then((h) => C.pub.waitForTransactionReceipt({ hash: h })).then((r) => { if (r.status !== 'success') throw new Error('reverted'); }));
  await assert.rejects(W.deployContract({ abi: SB.abi, bytecode: SB.bytecode, args: [F.account.address, A.warp], gas: 3_000_000n }).then((h) => C.pub.waitForTransactionReceipt({ hash: h })).then((r) => { if (r.status !== 'success') throw new Error('reverted'); }));
  results.checks.constructor = 'ok';
});

test('native coin in: swaps through WOYS and bridges exactly what the router quotes, burning it, nothing left behind', async () => {
  const amountIn = parseEther('100');
  const path = [A.woys, A.warp];
  const quote = await out(amountIn, path);
  const supply0 = await read(A.warp, ERC20, 'totalSupply');
  const r = await write(A.sb, SB.abi, 'swapAndBridge', [zeroAddress, amountIn, quote, path, DOMAIN, to32(U.account.address), await deadline()], { wallet: U, value: amountIn });
  const [s] = sent(r);
  assert.equal(s.args.amountOrId, quote);
  assert.equal(s.args.destination, DOMAIN);
  assert.equal(s.args.recipient.toLowerCase(), to32(U.account.address).toLowerCase());
  const [ev] = swapped(r);
  assert.equal(ev.eventName, 'SwapAndBridge');
  assert.equal(ev.args.sender.toLowerCase(), U.account.address.toLowerCase());
  assert.equal(ev.args.tokenIn, zeroAddress);
  assert.equal(ev.args.amountIn, amountIn);
  assert.equal(ev.args.bridged, quote);
  assert.equal(supply0 - (await read(A.warp, ERC20, 'totalSupply')), quote, 'the bridged amount is burned here');
  await holdsNothing('native in');
  results.gas.nativeOneHop = r.gasUsed;
  results.checks.nativeIn = { amountIn, bridged: quote };
});

test('token in through two pools: exact approval used up, router allowance back to zero, nothing left behind', async () => {
  const amountIn = parseEther('300');
  const path = [A.usd, A.woys, A.warp];
  const quote = await out(amountIn, path);
  await write(A.usd, ERC20, 'approve', [A.sb, amountIn], { wallet: U });
  const r = await write(A.sb, SB.abi, 'swapAndBridge', [A.usd, amountIn, quote, path, DOMAIN, to32(F.account.address), await deadline()], { wallet: U });
  const [s] = sent(r);
  assert.equal(s.args.amountOrId, quote);
  assert.equal(s.args.recipient.toLowerCase(), to32(F.account.address).toLowerCase(), 'any recipient the caller names');
  assert.equal(await read(A.usd, ERC20, 'allowance', [U.account.address, A.sb]), 0n);
  await holdsNothing('token in');
  results.gas.tokenTwoHops = r.gasUsed;
  results.checks.tokenIn = { amountIn, bridged: quote };
});

test('fee-on-transfer token: swaps what arrived and bridges what the pools gave', async () => {
  const amountIn = parseEther('1000');
  const path = [A.fot, A.woys, A.warp];
  // what the pools would give for the full amount, before this swap moves them
  const ideal = await out(amountIn, path);
  await write(A.fot, ERC20, 'approve', [A.sb, amountIn], { wallet: U });
  const r = await write(A.sb, SB.abi, 'swapAndBridge', [A.fot, amountIn, 1n, path, DOMAIN, to32(U.account.address), await deadline()], { wallet: U });
  const [s] = sent(r);
  const [ev] = swapped(r);
  assert.ok(s.args.amountOrId > 0n);
  assert.equal(ev.args.bridged, s.args.amountOrId);
  assert.ok(s.args.amountOrId < ideal, 'less than a token without the transfer fee would give');
  await holdsNothing('fee-on-transfer');
  results.checks.feeOnTransfer = { bridged: s.args.amountOrId };
});

test('bridge fee: exactly the quoted fee goes to the route and the rest comes back in the same transaction', async () => {
  const fee = parseEther('0.01');
  await write(A.warp, Warp.abi, 'setFees', [fee, 0n, 0n, zeroAddress]);
  try {
    const amountIn = parseEther('10');
    const path = [A.woys, A.warp];
    const quote = await out(amountIn, path);
    const bal0 = await C.pub.getBalance({ address: U.account.address });
    const r = await write(A.sb, SB.abi, 'swapAndBridge', [zeroAddress, amountIn, quote, path, DOMAIN, to32(U.account.address), await deadline()], { wallet: U, value: amountIn + 3n * fee });
    assert.equal(await read(A.warp, Warp.abi, 'lastValue'), fee, 'the route got exactly its quote');
    const spent = bal0 - (await C.pub.getBalance({ address: U.account.address }));
    assert.equal(spent, amountIn + fee + r.gasUsed * r.effectiveGasPrice, 'paid amount + quoted fee + gas, the extra came back');
    // a token in, the fee paid in the native coin
    await write(A.usd, ERC20, 'approve', [A.sb, parseEther('3')], { wallet: U });
    await write(A.sb, SB.abi, 'swapAndBridge', [A.usd, parseEther('3'), 1n, [A.usd, A.woys, A.warp], DOMAIN, to32(U.account.address), await deadline()], { wallet: U, value: fee });
    assert.equal(await read(A.warp, Warp.abi, 'lastValue'), fee);
    await reverts(A.sb, SB.abi, 'swapAndBridge', [zeroAddress, amountIn, 1n, path, DOMAIN, to32(U.account.address), await deadline()], 'bridge fee not covered', { value: amountIn + fee / 2n });
    await holdsNothing('bridge fee');
  } finally {
    await write(A.warp, Warp.abi, 'setFees', [0n, 0n, 0n, zeroAddress]);
  }
  results.checks.bridgeFee = 'ok';
});

test('a route that charges a fee in its own token, an external fee or a fee in a token is refused', async () => {
  const args = async () => [zeroAddress, parseEther('1'), 1n, [A.woys, A.warp], DOMAIN, to32(U.account.address), await deadline()];
  for (const [fees, label] of [[[0n, 1n, 0n, zeroAddress], 'token fee'], [[0n, 0n, 1n, zeroAddress], 'external fee'], [[1n, 0n, 0n, A.usd], 'fee token']]) {
    await write(A.warp, Warp.abi, 'setFees', fees);
    await reverts(A.sb, SB.abi, 'swapAndBridge', await args(), 'route charges a token fee', { value: parseEther('1') + 1n });
    results.checks[`refuses ${label}`] = 'ok';
  }
  await write(A.warp, Warp.abi, 'setFees', [0n, 0n, 0n, zeroAddress]);
});

test('guards: slippage, deadline, path ends, zero amounts, recipient, value, unknown destination', async () => {
  const d = await deadline();
  const amountIn = parseEther('5');
  const p = [A.woys, A.warp];
  const quote = await out(amountIn, p);
  const call = (over = {}) => {
    const v = { tokenIn: zeroAddress, amountIn, min: quote, path: p, dest: DOMAIN, rcpt: to32(U.account.address), d, ...over };
    return [v.tokenIn, v.amountIn, v.min, v.path, v.dest, v.rcpt, v.d];
  };
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ min: quote + 1n }), 'INSUFFICIENT_OUTPUT_AMOUNT', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ d: 1n }), 'EXPIRED', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ path: [A.warp, A.woys] }), 'path must end at the bridged token', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ path: [A.warp] }), 'path must end at the bridged token', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ path: [A.usd, A.woys, A.warp] }), 'swaps from the wrapped coin', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ tokenIn: A.usd, path: [A.woys, A.warp] }), 'path must start at the token paid');
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ tokenIn: A.warp, path: [A.warp, A.woys, A.warp] }), 'through the route itself');
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ amountIn: 0n }), 'zero amount', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ min: 0n }), 'zero amount', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ rcpt: pad('0x0', { size: 32 }) }), 'no recipient', { value: amountIn });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call(), 'value below amount', { value: amountIn - 1n });
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ dest: 1 }), 'No router enrolled for domain', { value: amountIn });
  // a token the caller has not approved
  await reverts(A.sb, SB.abi, 'swapAndBridge', call({ tokenIn: A.usd, path: [A.usd, A.woys, A.warp], min: 1n }), 'ERC20InsufficientAllowance|0xfb8f41b2');
  results.checks.guards = 13;
});

test('reentrancy: a token that calls back from transferFrom is stopped by the guard; the outer transfer completes', async () => {
  await write(A.rnt, RNT.abi, 'arm', [A.sb, [A.rnt, A.woys, A.warp]]);
  const amountIn = parseEther('10');
  await write(A.rnt, ERC20, 'approve', [A.sb, amountIn], { wallet: U });
  const r = await write(A.sb, SB.abi, 'swapAndBridge', [A.rnt, amountIn, 1n, [A.rnt, A.woys, A.warp], DOMAIN, to32(U.account.address), await deadline()], { wallet: U });
  assert.equal(await read(A.rnt, RNT.abi, 'attempted'), true);
  assert.equal(await read(A.rnt, RNT.abi, 'reentered'), false);
  // ReentrancyGuardReentrantCall()
  assert.equal((await read(A.rnt, RNT.abi, 'lastError')).slice(0, 10), '0x3ee5aeb5');
  assert.equal(sent(r).length, 1);
  await holdsNothing('reentrancy');
  results.checks.reentrancy = 'blocked';
});

test('refund to a caller that cannot receive the coin: the whole transfer reverts; with the exact value it goes through', async () => {
  const nrc = await deploy(NRC);
  const amountIn = parseEther('2');
  const p = [A.woys, A.warp];
  const d = await deadline();
  const data = encodeFunctionData({ abi: SB.abi, functionName: 'swapAndBridge', args: [zeroAddress, amountIn, 1n, p, DOMAIN, to32(U.account.address), d] });
  await reverts(nrc, NRC.abi, 'call', [A.sb, data], 'refund failed', { value: amountIn + 1n });
  await write(nrc, NRC.abi, 'call', [A.sb, data], { wallet: U, value: amountIn });
  await holdsNothing('no-receive caller');
  results.checks.refundFailure = 'reverts whole transfer';
});

test('native coin sent to the contract by mistake goes to the next caller as a refund', async () => {
  await C.pub.waitForTransactionReceipt({ hash: await F.sendTransaction({ to: A.sb, value: parseEther('1') }) });
  assert.equal(await C.pub.getBalance({ address: A.sb }), parseEther('1'));
  const amountIn = parseEther('1');
  const bal0 = await C.pub.getBalance({ address: U.account.address });
  const r = await write(A.sb, SB.abi, 'swapAndBridge', [zeroAddress, amountIn, 1n, [A.woys, A.warp], DOMAIN, to32(U.account.address), await deadline()], { wallet: U, value: amountIn });
  const spent = bal0 - (await C.pub.getBalance({ address: U.account.address }));
  assert.equal(spent, amountIn - parseEther('1') + r.gasUsed * r.effectiveGasPrice);
  await holdsNothing('stray coin');
  results.checks.strayCoin = 'passed on';
});
