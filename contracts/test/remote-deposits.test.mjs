// OysBioRemoteDeposits (contracts/src/intents/OysBioRemoteDeposits.sol) on a local chain standing in for Base, with
// WETH9 (the vendored WOYS), a stand-in Across SpokePool (depositV3 decoded from the calldata as the real one reads it)
// and a stand-in native warp route (Hyperlane 12.3.0 HypNative behaviour): one-time deposit addresses that send the ETH
// that reaches them on through Across to another chain, or into the OysBio bridge, in full and as their terms say, or
// back to the refund address. After every execute the deposit address holds nothing.
//   node --test contracts/test/remote-deposits.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseEther, pad, decodeEventLog, zeroAddress, encodeAbiParameters, keccak256, getContractAddress, concatHex, getAddress, parseAbi, encodeFunctionData } from 'viem';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const ven = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'vendor', 'uniswap-v2', `${n}.json`), 'utf8'));
const results = { startedAt: new Date().toISOString(), checks: {}, gas: {} };
const GAS = 3_000_000n;
const HOME = 69797; // the Hyperlane domain of OysBio Chain
const ARB = 42161n;
const ARB_WETH = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';

const WETH = ven('WOYS');
const RD = art('OysBioRemoteDeposits');
const RA = art('RemoteDepositAccount');
const SPOKE = art('MockSpokePool');
const NW = art('MockNativeWarp');
const S = art('SimpleToken');
const REJ = art('RejectingRecipient');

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
const bal = (who) => C.pub.getBalance({ address: who });
const wbal = (who) => read(A.weth, WETH.abi, 'balanceOf', [who]);
const addressOf = (t) => read(A.rd, RD.abi, 'addressOf', [t]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logsOf = (r, abi, address) => r.logs.filter((l) => l.address.toLowerCase() === address.toLowerCase())
  .map((l) => { try { return decodeEventLog({ abi, data: l.data, topics: l.topics }); } catch { return null; } }).filter(Boolean);
const gasCost = (r) => r.gasUsed * r.effectiveGasPrice;

async function terms(over = {}) {
  return {
    action: 0, minAmountIn: parseEther('0.01'), destinationChainId: ARB, recipient: F.account.address, outputToken: ARB_WETH,
    minAmountOut: parseEther('0.0099'), refundTo: U.account.address, deadline: (await now()) + 3600n,
    quoteId: '0x' + crypto.randomBytes(32).toString('hex'), ...over,
  };
}
const warpTerms = (over = {}) => terms({ action: 1, destinationChainId: 0n, outputToken: zeroAddress, minAmountOut: 0n, recipient: X.account.address, ...over });
async function quote(over = {}) {
  const t = Number(await now());
  return { outputAmount: parseEther('0.00995'), exclusiveRelayer: zeroAddress, quoteTimestamp: t - 5, fillDeadline: t + 7200, exclusivityDeadline: 0, ...over };
}
async function empty(dep, label) {
  assert.equal(await bal(dep), 0n, `${label}: ETH left`);
  assert.equal(await wbal(dep), 0n, `${label}: WETH left`);
}

before(async () => {
  C = await startChain({ port: 32970, accounts: 4 });
  [W, U, F, X] = C.wallets;
  A.weth = await deploy(WETH);
  A.spoke = await deploy(SPOKE, [A.weth]);
  A.warp = await deploy(NW, [HOME]);
  A.rd = await deploy(RD, [A.spoke, A.warp, HOME]);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.rej = await deploy(REJ);
});

after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'remote-deposits.json'), JSON.stringify({ ...results, finishedAt: new Date().toISOString() }, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
  if (C) await C.stop();
});

test('the factory: its wrapped coin is the spoke pool\'s, a warp route must be a native one, the spoke pool a contract', async () => {
  assert.equal((await read(A.rd, RD.abi, 'wrappedNative')).toLowerCase(), A.weth.toLowerCase());
  assert.equal(await read(A.rd, RD.abi, 'homeDomain'), HOME);
  await assert.rejects(deploy(RD, [U.account.address, A.warp, HOME]), 'a spoke pool without code');
  const synthetic = await deploy(NW, [HOME]);
  await write(synthetic, NW.abi, 'setNotNative', [true]);
  await assert.rejects(deploy(RD, [A.spoke, synthetic, HOME]), 'a route that is not native');
  await assert.rejects(deploy(RD, [A.spoke, A.warp, 0]), 'no home domain');
  // Across only (no bridge on this chain): allowed, and a WARP action is then refused
  const acrossOnly = await deploy(RD, [A.spoke, zeroAddress, 0]);
  const t = await warpTerms();
  await reverts(acrossOnly, RD.abi, 'execute', [t, await quote()], 'bad bridge transfer');
  results.checks.factory = true;
});

test('the deposit address computed as the page computes it (CREATE2 with the account\'s creation code) is the factory\'s', async () => {
  const t = await terms();
  const TERMS = [{ type: 'tuple', components: RD.abi.find((x) => x.name === 'addressOf').inputs[0].components }];
  const h = keccak256(encodeAbiParameters(TERMS, [t]));
  const args = encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'bytes32' }], [A.spoke, A.weth, A.warp, HOME, h]);
  const mine = getContractAddress({ opcode: 'CREATE2', from: getAddress(A.rd), salt: h, bytecode: concatHex([RA.bytecode, args]) });
  assert.equal(mine, await addressOf(t));
  // and the page's copy of the creation code is this build's
  const page = fs.readFileSync(path.join(HERE, '..', '..', 'explorer', 'web', 'src', 'lib', 'intents-account.js'), 'utf8');
  assert.ok(page.includes(`REMOTE_ACCOUNT_CREATION_CODE = '${RA.bytecode}'`), 'explorer/web/src/lib/intents-account.js is current');
  results.checks.address = true;
});

test('Across: all the ETH goes into one Across deposit, as the terms say; the refund address is the depositor; nothing stays', async () => {
  const t = await terms();
  const dep = await addressOf(t);
  await pay(U, dep, parseEther('0.01'));
  const q = await quote({ exclusiveRelayer: W.account.address, exclusivityDeadline: 3 });
  const x0 = await bal(X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, q], { wallet: X, value: parseEther('0.001') });
  results.gas.acrossFirst = r.gasUsed;
  assert.equal(x0 - (await bal(X.account.address)), gasCost(r), 'the caller paid the gas only; its value came back');
  const d = await read(A.spoke, SPOKE.abi, 'last');
  assert.equal(d.depositor, getAddress(U.account.address), 'depositor = refund address');
  assert.equal(d.recipient, getAddress(F.account.address));
  assert.equal(d.inputToken, getAddress(A.weth));
  assert.equal(d.outputToken, getAddress(ARB_WETH));
  assert.equal(d.inputAmount, parseEther('0.01'));
  assert.equal(d.outputAmount, q.outputAmount);
  assert.equal(d.destinationChainId, ARB);
  assert.equal(d.exclusiveRelayer, getAddress(W.account.address));
  assert.equal(d.quoteTimestamp, q.quoteTimestamp);
  assert.equal(d.fillDeadline, q.fillDeadline);
  assert.equal(d.exclusivityDeadline, 3);
  assert.equal(d.caller, getAddress(dep));
  assert.equal(await read(A.spoke, SPOKE.abi, 'messageOf', [(await read(A.spoke, SPOKE.abi, 'count')) - 1n]), '0x', 'no message');
  // the call the deposit address made is, byte for byte, the standard ABI encoding of depositV3 (the real SpokePool
  // decodes it with the compiler's decoder, not as this stand-in does)
  const trace = await C.pub.request({ method: 'debug_traceTransaction', params: [r.transactionHash, { tracer: 'callTracer' }] });
  const calls = [];
  const walk = (c) => { calls.push(c); (c.calls || []).forEach(walk); };
  walk(trace);
  const toSpoke = calls.find((c) => c.to && c.to.toLowerCase() === A.spoke.toLowerCase());
  const DEPOSIT_V3 = parseAbi(['function depositV3(address depositor, address recipient, address inputToken, address outputToken, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId, address exclusiveRelayer, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityDeadline, bytes message) payable']);
  const want = encodeFunctionData({ abi: DEPOSIT_V3, functionName: 'depositV3', args: [U.account.address, F.account.address, A.weth, ARB_WETH, parseEther('0.01'), q.outputAmount, ARB, W.account.address, q.quoteTimestamp, q.fillDeadline, 3, '0x'] });
  assert.equal(toSpoke.input.toLowerCase(), want.toLowerCase(), 'depositV3 calldata');
  assert.equal(BigInt(toSpoke.value), parseEther('0.01'));
  assert.equal(await wbal(A.spoke), parseEther('0.01'), 'the spoke pool holds the deposit, wrapped');
  const ev = logsOf(r, RA.abi, dep).find((e) => e.eventName === 'Executed');
  assert.equal(ev.args.amountIn, parseEther('0.01'));
  assert.equal(ev.args.amountOut, q.outputAmount);
  await empty(dep, 'across');
  await reverts(A.rd, RD.abi, 'execute', [t, await quote()], 'already executed');
  results.checks.across = true;
});

test('Across: wrapped ETH that reached the address (Across pays a contract in WETH) is unwrapped and sent with the rest', async () => {
  const t = await terms({ minAmountIn: parseEther('0.02'), minAmountOut: parseEther('0.0199') });
  const dep = await addressOf(t);
  await write(A.weth, WETH.abi, 'deposit', [], { wallet: U, value: parseEther('0.015') });
  await write(A.weth, WETH.abi, 'transfer', [dep, parseEther('0.015')], { wallet: U });
  await pay(U, dep, parseEther('0.005'));
  await write(A.rd, RD.abi, 'execute', [t, await quote({ outputAmount: parseEther('0.0199') })], { wallet: X });
  assert.equal((await read(A.spoke, SPOKE.abi, 'last')).inputAmount, parseEther('0.02'));
  await empty(dep, 'weth');
  results.checks.wrapped = true;
});

test('Across: refused below the minimum in or out, above the input, with a far or past fill deadline, a long exclusivity, after the deadline, or under other terms', async () => {
  const t = await terms();
  const dep = await addressOf(t);
  await pay(U, dep, parseEther('0.009'));
  await reverts(A.rd, RD.abi, 'execute', [t, await quote()], 'deposit below the minimum');
  await pay(U, dep, parseEther('0.001'));
  await reverts(A.rd, RD.abi, 'execute', [t, await quote({ outputAmount: parseEther('0.0098') })], 'below the minimum out');
  await reverts(A.rd, RD.abi, 'execute', [t, await quote({ outputAmount: parseEther('0.011') })], 'output above the input');
  const n = Number(await now());
  await reverts(A.rd, RD.abi, 'execute', [t, await quote({ fillDeadline: n + 4 * 3600 })], 'bad fill deadline');
  await reverts(A.rd, RD.abi, 'execute', [t, await quote({ fillDeadline: n - 1 })], 'bad fill deadline');
  await reverts(A.rd, RD.abi, 'execute', [t, await quote({ exclusivityDeadline: 601 })], 'exclusivity too long');
  await reverts(A.rd, RD.abi, 'execute', [t, await quote({ quoteTimestamp: n - 7200 })], 'InvalidQuoteTimestamp');
  // through the factory other terms are simply another (empty) address; the account itself refuses them
  await reverts(A.rd, RD.abi, 'execute', [{ ...t, recipient: X.account.address }, await quote()], 'deposit below the minimum');
  await write(A.rd, RD.abi, 'deploy', [t], { wallet: X });
  await reverts(dep, RA.abi, 'execute', [{ ...t, recipient: X.account.address }, await quote()], 'not the terms of this address');
  await reverts(dep, RA.abi, 'refund', [{ ...t, deadline: 1n }], 'not the terms of this address');
  // terms that could never be right
  for (const [over, why] of [
    [{ destinationChainId: 0n }, 'bad Across transfer'],
    [{ destinationChainId: BigInt(await C.pub.getChainId()) }, 'bad Across transfer'],
    [{ outputToken: zeroAddress }, 'bad Across transfer'],
    [{ minAmountOut: 0n }, 'bad Across transfer'],
    [{ recipient: zeroAddress }, 'no recipient or refund address'],
    [{ refundTo: zeroAddress }, 'no recipient or refund address'],
    [{ action: 3 }, 'unknown action'],
  ]) {
    const b = await terms(over);
    await pay(U, await addressOf(b), parseEther('0.01'));
    await reverts(A.rd, RD.abi, 'execute', [b, await quote()], why);
  }
  // a paused spoke pool: nothing moves, the deposit waits (and goes back after the deadline)
  await write(A.spoke, SPOKE.abi, 'setPaused', [true]);
  await reverts(A.rd, RD.abi, 'execute', [t, await quote()], 'DepositsArePaused');
  await write(A.spoke, SPOKE.abi, 'setPaused', [false]);
  await write(A.rd, RD.abi, 'execute', [t, await quote()], { wallet: X });
  await empty(dep, 'after refusals');
  const late = await terms({ deadline: (await now()) + 2n });
  await pay(U, await addressOf(late), parseEther('0.01'));
  await sleep(3000);
  await pay(W, W.account.address, 0n);
  await reverts(A.rd, RD.abi, 'execute', [late, await quote()], 'expired');
  results.checks.refusals = true;
});

test('bridge (WARP): all the ETH into the native route to the OysBio address, the route\'s native fee paid from the caller\'s value', async () => {
  await write(A.warp, NW.abi, 'setFees', [parseEther('0.0002'), 0n, 0n]);
  const t = await warpTerms();
  const dep = await addressOf(t);
  await pay(U, dep, parseEther('0.03'));
  await reverts(A.rd, RD.abi, 'execute', [t, await quote()], 'bridge fee not covered', { value: parseEther('0.0001') });
  const x0 = await bal(X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, await quote()], { wallet: X, value: parseEther('0.001') });
  results.gas.warpFirst = r.gasUsed;
  assert.equal(x0 - (await bal(X.account.address)), gasCost(r) + parseEther('0.0002'), 'the caller paid the gas and the route fee only');
  assert.equal(await read(A.warp, NW.abi, 'lastAmount'), parseEther('0.03'));
  assert.equal(await read(A.warp, NW.abi, 'lastValue'), parseEther('0.0302'));
  assert.equal(await read(A.warp, NW.abi, 'lastRecipient'), pad(X.account.address.toLowerCase(), { size: 32 }));
  const ev = logsOf(r, RA.abi, dep).find((e) => e.eventName === 'Executed');
  assert.notEqual(ev.args.messageId, pad('0x0', { size: 32 }), 'the bridge message is named');
  await empty(dep, 'warp');
  // a route that charges a fee on the amount is refused: the full amount must arrive
  await write(A.warp, NW.abi, 'setFees', [0n, parseEther('0.0001'), 0n]);
  const t2 = await warpTerms();
  await pay(U, await addressOf(t2), parseEther('0.01'));
  await reverts(A.rd, RD.abi, 'execute', [t2, await quote()], 'route charges a fee on the amount');
  await write(A.warp, NW.abi, 'setFees', [0n, 0n, 0n]);
  await write(A.rd, RD.abi, 'execute', [t2, await quote()], { wallet: X });
  for (const [over, why] of [[{ destinationChainId: 1n }, 'bad bridge transfer'], [{ outputToken: ARB_WETH }, 'bad bridge transfer'], [{ minAmountOut: 1n }, 'bad bridge transfer']]) {
    const b = await warpTerms(over);
    await pay(U, await addressOf(b), parseEther('0.01'));
    await reverts(A.rd, RD.abi, 'execute', [b, await quote()], why);
  }
  results.checks.warp = true;
});

test('pay (NEAR Intents): all the ETH to the one address of the terms, the caller\'s value back; never anything else', async () => {
  const near = '0x' + 'b9'.repeat(20); // a 1Click deposit address on Base (a plain account)
  const t = await terms({ action: 2, destinationChainId: 0n, outputToken: zeroAddress, minAmountOut: 0n, recipient: near, minAmountIn: parseEther('0.01') });
  const dep = await addressOf(t);
  await pay(U, dep, parseEther('0.004'));
  await reverts(A.rd, RD.abi, 'execute', [t, await quote()], 'deposit below the minimum');
  await write(A.weth, WETH.abi, 'deposit', [], { wallet: U, value: parseEther('0.007') });
  await write(A.weth, WETH.abi, 'transfer', [dep, parseEther('0.007')], { wallet: U });
  const n0 = await bal(near);
  const x0 = await bal(X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, await quote()], { wallet: X, value: parseEther('0.001') });
  results.gas.payFirst = r.gasUsed;
  assert.equal((await bal(near)) - n0, parseEther('0.011'), 'everything, the wrapped part unwrapped');
  assert.equal(x0 - (await bal(X.account.address)), gasCost(r), 'the caller paid the gas only');
  const ev = logsOf(r, RA.abi, dep).find((e) => e.eventName === 'Executed');
  assert.equal(ev.args.amountOut, parseEther('0.011'));
  await empty(dep, 'pay');
  await reverts(A.rd, RD.abi, 'execute', [t, await quote()], 'already executed');
  for (const over of [{ destinationChainId: 1n }, { outputToken: ARB_WETH }, { minAmountOut: 1n }]) {
    const b = await terms({ action: 2, destinationChainId: 0n, outputToken: zeroAddress, minAmountOut: 0n, recipient: near, ...over });
    await pay(U, await addressOf(b), parseEther('0.01'));
    await reverts(A.rd, RD.abi, 'execute', [b, await quote()], 'bad payment');
  }
  // an address that refuses ETH: nothing moves, it goes back after the deadline
  const rj = await terms({ action: 2, destinationChainId: 0n, outputToken: zeroAddress, minAmountOut: 0n, recipient: A.rej });
  await pay(U, await addressOf(rj), parseEther('0.01'));
  await reverts(A.rd, RD.abi, 'execute', [rj, await quote()], 'payment failed');
  results.checks.pay = true;
});

test('refund: never before the deadline; afterwards all the ETH and WETH to the refund address; after execution what arrives later', async () => {
  const t = await terms({ deadline: (await now()) + 3n });
  const dep = await addressOf(t);
  await pay(W, dep, parseEther('0.004'));
  await write(A.weth, WETH.abi, 'deposit', [], { wallet: W, value: parseEther('0.001') });
  await write(A.weth, WETH.abi, 'transfer', [dep, parseEther('0.001')], { wallet: W });
  await reverts(A.rd, RD.abi, 'refund', [t], 'not refundable before the deadline');
  await sleep(4000);
  await pay(W, W.account.address, 0n);
  const u0 = await bal(U.account.address);
  await write(A.rd, RD.abi, 'refund', [t], { wallet: X });
  assert.equal((await bal(U.account.address)) - u0, parseEther('0.005'));
  await empty(dep, 'refund');
  // a token sent by mistake
  await write(A.usd, S.abi, 'transfer', [dep, parseEther('5')]);
  await write(A.rd, RD.abi, 'refundToken', [t, A.usd], { wallet: X });
  assert.equal(await read(A.usd, S.abi, 'balanceOf', [U.account.address]), parseEther('5'));
  // after execution: ETH sent later goes to the refund address at once
  const e = await terms();
  const de = await addressOf(e);
  await pay(U, de, parseEther('0.01'));
  await write(A.rd, RD.abi, 'execute', [e, await quote()], { wallet: X });
  await pay(W, de, parseEther('0.002'));
  const u1 = await bal(U.account.address);
  await write(A.rd, RD.abi, 'refund', [e], { wallet: X });
  assert.equal((await bal(U.account.address)) - u1, parseEther('0.002'));
  // a refund address that refuses ETH: the refund reverts before execution (so a keeper must not take such an
  // address), and after execution the stray ETH stays without blocking anything
  const r = await terms({ refundTo: A.rej, deadline: (await now()) + 2n });
  await pay(U, await addressOf(r), parseEther('0.001'));
  await sleep(3000);
  await pay(W, W.account.address, 0n);
  await reverts(A.rd, RD.abi, 'refund', [r], 'refund failed');
  results.checks.refund = true;
});

test('the factory hands back only what is left of the caller\'s own value, never ETH sent to it by mistake', async () => {
  await write(A.warp, NW.abi, 'setFees', [parseEther('0.0003'), 0n, 0n]);
  const t = await warpTerms();
  const dep = await addressOf(t);
  await pay(W, A.rd, parseEther('1'));
  await pay(U, dep, parseEther('0.01'));
  const x0 = await bal(X.account.address);
  const r = await write(A.rd, RD.abi, 'execute', [t, await quote()], { wallet: X, value: parseEther('0.01') });
  assert.equal(x0 - (await bal(X.account.address)), gasCost(r) + parseEther('0.0003'));
  assert.equal(await bal(A.rd), parseEther('1'), 'the stray ETH was not handed out');
  await empty(dep, 'factory');
  const r1 = await write(A.rd, RD.abi, 'deploy', [await terms()], { wallet: X });
  assert.equal(logsOf(r1, RD.abi, A.rd).filter((e) => e.eventName === 'AccountDeployed').length, 1);
  results.checks.factoryValue = true;
});
