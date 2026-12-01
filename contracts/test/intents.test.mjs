// OysBio Intents (contracts/src/intents) on a local OysBio chain: the settlement ledger after the NEAR Intents verifier
// (deposits, signed payloads with give/take, transfers and withdrawals, a batch that must balance per token, nonces,
// deadlines, EIP-712 and ERC-1271 signatures, withdrawals through a bridge route) and the 1Click-style deposit
// addresses (counterfactual, executed with a solver offer, pay out, bridge out or shield into the privacy pool,
// refunds). After every scenario the ledger is checked against what the contract holds.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEther, pad, zeroAddress, hashTypedData, keccak256, toHex, decodeEventLog, encodeAbiParameters } from 'viem';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const results = { startedAt: new Date().toISOString(), checks: {}, gas: {} };
const GAS = 3_000_000n;
const DOMAIN_ID = 11155111;
const NATIVE = zeroAddress;

const V = art('OysBioIntents');
const D = art('OysBioIntentDeposits');
const ACC = art('IntentDepositAccount');
const S = art('SimpleToken');
const FOT = art('FeeOnTransferToken');
const Warp = art('MockWarpRoute');
const SP = art('MockShieldPool');
const SE = art('MockShieldEntrypoint');
const ERC20 = S.abi;

let C, W, U, F, X;
const A = {};
let chainId;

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
async function reverts(address, abi, functionName, args, reason, { wallet = W, value = 0n } = {}) {
  await assert.rejects(C.pub.simulateContract({ account: wallet.account, address, abi, functionName, args, value }), (e) => {
    assert.match(String(e.shortMessage || e.message) + String(e.details || '') + String(e.metaMessages || ''), new RegExp(reason));
    return true;
  });
}
const read = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });
const now = async () => (await C.pub.getBlock()).timestamp;
const ledger = (acct, token) => read(A.v, V.abi, 'balanceOf', [acct, token]);
const to32 = (a) => pad(a, { size: 32 });

const TYPES = {
  Payload: [
    { name: 'signer', type: 'address' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    { name: 'give', type: 'Amount[]' }, { name: 'take', type: 'Amount[]' }, { name: 'transfers', type: 'Transfer[]' },
    { name: 'withdrawals', type: 'Withdrawal[]' }, { name: 'memo', type: 'bytes32' },
  ],
  Amount: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }],
  Transfer: [{ name: 'to', type: 'address' }, { name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }],
  Withdrawal: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'to', type: 'address' }, { name: 'destination', type: 'uint32' }, { name: 'remoteRecipient', type: 'bytes32' }],
};
const domain = () => ({ name: 'OysBio Intents', version: '1', chainId, verifyingContract: A.v });
let nonceSeq = 1000n;
async function payload(signer, over = {}) {
  return { signer, nonce: nonceSeq++, deadline: (await now()) + 3600n, give: [], take: [], transfers: [], withdrawals: [], memo: pad('0x0', { size: 32 }), ...over };
}
const sign = async (wallet, p) => ({ payload: p, signature: await wallet.signTypedData({ domain: domain(), types: TYPES, primaryType: 'Payload', message: p }) });

// every token: what the ledger owes its accounts is held by the contract
async function solvent(label) {
  const accounts = [W, U, F, X].map((w) => w.account.address).concat(A.extra || []);
  for (const token of [NATIVE, A.usd, A.fot, A.warp]) {
    let owed = 0n;
    for (const a of accounts) owed += await ledger(a, token);
    const held = token === NATIVE ? await C.pub.getBalance({ address: A.v }) : await read(token, ERC20, 'balanceOf', [A.v]);
    assert.ok(held >= owed, `${label}: ${token} owed ${owed} held ${held}`);
  }
}

before(async () => {
  C = await startChain({ port: 32900, accounts: 4 });
  [W, U, F, X] = C.wallets;
  chainId = await C.pub.getChainId();
  A.v = await deploy(V);
  A.usd = await deploy(S, ['Test USD', 'tUSD']);
  A.fot = await deploy(FOT);
  A.warp = await deploy(Warp, [DOMAIN_ID]);
  A.pool = await deploy(SP);
  A.entry = await deploy(SE, [A.pool, parseEther('0.01')]);
  A.dep = await deploy(D, [A.v, A.entry, A.pool]);
  await write(A.warp, Warp.abi, 'mint', [W.account.address, parseEther('100')]);
  await write(A.warp, Warp.abi, 'mint', [U.account.address, parseEther('10')]);
  for (const t of [A.usd, A.fot]) await write(t, ERC20, 'transfer', [U.account.address, parseEther('10000')]);
  // the solver (W) keeps inventory in the ledger
  for (const t of [A.usd, A.warp]) {
    await write(t, ERC20, 'approve', [A.v, parseEther('1000000')]);
    await write(A.v, V.abi, 'deposit', [t, t === A.warp ? parseEther('50') : parseEther('100000'), W.account.address]);
  }
  await write(A.v, V.abi, 'depositNative', [W.account.address], { value: parseEther('1000') });
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'intents.json'), JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  if (C) await C.stop();
});

test('EIP-712: the digest the contract checks is the typed-data hash a wallet signs', async () => {
  const p = await payload(U.account.address, { give: [{ token: A.usd, amount: 5n }], take: [{ token: A.warp, amount: 7n }], withdrawals: [{ token: A.warp, amount: 7n, to: zeroAddress, destination: DOMAIN_ID, remoteRecipient: to32(U.account.address) }] });
  const onChain = await read(A.v, V.abi, 'hashPayload', [p]);
  assert.equal(onChain, hashTypedData({ domain: domain(), types: TYPES, primaryType: 'Payload', message: p }));
  results.checks.eip712 = 'same digest';
});

test('deposits credit what arrives; zero amounts, the zero account and plain coin transfers are refused', async () => {
  await write(A.usd, ERC20, 'approve', [A.v, parseEther('100')], { wallet: U });
  await write(A.v, V.abi, 'deposit', [A.usd, parseEther('100'), U.account.address], { wallet: U });
  assert.equal(await ledger(U.account.address, A.usd), parseEther('100'));
  await write(A.fot, ERC20, 'approve', [A.v, parseEther('100')], { wallet: U });
  await write(A.v, V.abi, 'deposit', [A.fot, parseEther('100'), U.account.address], { wallet: U });
  assert.equal(await ledger(U.account.address, A.fot), parseEther('99'), 'a fee-on-transfer token is credited with what arrived');
  await write(A.v, V.abi, 'depositNative', [U.account.address], { wallet: U, value: parseEther('3') });
  assert.equal(await ledger(U.account.address, NATIVE), parseEther('3'));
  await reverts(A.v, V.abi, 'deposit', [A.usd, 0n, U.account.address], 'ZeroAmount', { wallet: U });
  await reverts(A.v, V.abi, 'deposit', [A.usd, 1n, zeroAddress], 'BadAccount', { wallet: U });
  await reverts(A.v, V.abi, 'deposit', [NATIVE, 1n, U.account.address], 'NativeRefused', { wallet: U });
  await reverts(A.v, V.abi, 'depositNative', [zeroAddress], 'BadAccount', { wallet: U, value: 1n });
  await assert.rejects(U.sendTransaction({ to: A.v, value: 1n, gas: 100_000n }).then((h) => C.pub.waitForTransactionReceipt({ hash: h })).then((r) => { if (r.status !== 'success') throw new Error('reverted'); }));
  await solvent('deposits');
  results.checks.deposits = 'ok';
});

test('direct withdrawals: a token and the coin on this chain, a bridged token through its route; bad shapes and overdrafts refused', async () => {
  const me = U.account.address;
  const b0 = await read(A.usd, ERC20, 'balanceOf', [F.account.address]);
  await write(A.v, V.abi, 'withdraw', [{ token: A.usd, amount: parseEther('10'), to: F.account.address, destination: 0, remoteRecipient: pad('0x0', { size: 32 }) }], { wallet: U });
  assert.equal((await read(A.usd, ERC20, 'balanceOf', [F.account.address])) - b0, parseEther('10'));
  const n0 = await C.pub.getBalance({ address: X.account.address });
  await write(A.v, V.abi, 'withdraw', [{ token: NATIVE, amount: parseEther('1'), to: X.account.address, destination: 0, remoteRecipient: pad('0x0', { size: 32 }) }], { wallet: U });
  assert.equal((await C.pub.getBalance({ address: X.account.address })) - n0, parseEther('1'));
  // bridge out: deposit the bridged token, withdraw it to the other chain
  await write(A.warp, ERC20, 'approve', [A.v, parseEther('2')], { wallet: U });
  await write(A.v, V.abi, 'deposit', [A.warp, parseEther('2'), me], { wallet: U });
  const supply0 = await read(A.warp, ERC20, 'totalSupply');
  const r = await write(A.v, V.abi, 'withdraw', [{ token: A.warp, amount: parseEther('2'), to: zeroAddress, destination: DOMAIN_ID, remoteRecipient: to32(F.account.address) }], { wallet: U });
  assert.equal(supply0 - (await read(A.warp, ERC20, 'totalSupply')), parseEther('2'), 'burned by the route');
  const ev = r.logs.filter((l) => l.address.toLowerCase() === A.v.toLowerCase()).map((l) => decodeEventLog({ abi: V.abi, data: l.data, topics: l.topics })).find((e) => e.eventName === 'Withdrawn');
  assert.equal(ev.args.destination, DOMAIN_ID);
  assert.equal(ev.args.remoteRecipient.toLowerCase(), to32(F.account.address).toLowerCase());
  assert.notEqual(ev.args.messageId, pad('0x0', { size: 32 }));
  const W0 = (o) => ({ token: A.usd, amount: 1n, to: F.account.address, destination: 0, remoteRecipient: pad('0x0', { size: 32 }), ...o });
  await reverts(A.v, V.abi, 'withdraw', [W0({ to: zeroAddress })], 'BadWithdrawal', { wallet: U });
  await reverts(A.v, V.abi, 'withdraw', [W0({ remoteRecipient: to32(F.account.address) })], 'BadWithdrawal', { wallet: U });
  await reverts(A.v, V.abi, 'withdraw', [W0({ destination: DOMAIN_ID, to: zeroAddress, remoteRecipient: to32(F.account.address) })], 'BadWithdrawal', { wallet: U });
  await reverts(A.v, V.abi, 'withdraw', [W0({ token: NATIVE, destination: DOMAIN_ID, to: zeroAddress, remoteRecipient: to32(F.account.address) })], 'BadWithdrawal', { wallet: U });
  await reverts(A.v, V.abi, 'withdraw', [W0({ amount: parseEther('1000000') })], 'panic|0x11|underflow|overflow', { wallet: U });
  await reverts(A.v, V.abi, 'withdraw', [W0({ amount: 0n })], 'ZeroAmount', { wallet: U });
  await solvent('withdrawals');
  results.gas.bridgeOut = r.gasUsed;
  results.checks.withdrawals = 'ok';
});

test('a swap settles both sides together: the user gives tUSD and takes the bridged token, the solver the reverse; anyone may submit it', async () => {
  const me = U.account.address, solver = W.account.address;
  const [u0, s0, uw0, sw0] = await Promise.all([ledger(me, A.usd), ledger(solver, A.usd), ledger(me, A.warp), ledger(solver, A.warp)]);
  const up = await sign(U, await payload(me, { give: [{ token: A.usd, amount: parseEther('30') }], take: [{ token: A.warp, amount: parseEther('0.01') }] }));
  const sp = await sign(W, await payload(solver, { give: [{ token: A.warp, amount: parseEther('0.01') }], take: [{ token: A.usd, amount: parseEther('30') }] }));
  const r = await write(A.v, V.abi, 'executeIntents', [[up, sp]], { wallet: X });
  assert.equal(u0 - (await ledger(me, A.usd)), parseEther('30'));
  assert.equal((await ledger(solver, A.usd)) - s0, parseEther('30'));
  assert.equal((await ledger(me, A.warp)) - uw0, parseEther('0.01'));
  assert.equal(sw0 - (await ledger(solver, A.warp)), parseEther('0.01'));
  await solvent('swap');
  results.gas.swap = r.gasUsed;
  results.checks.swap = 'ok';
});

test('refused, and nothing moves: an unbalanced batch, a wrong signature, an expired payload, a reused or cancelled nonce', async () => {
  const me = U.account.address, solver = W.account.address;
  const before = await ledger(me, A.usd);
  // the solver gives less than the user takes
  let up = await sign(U, await payload(me, { give: [{ token: A.usd, amount: 10n }], take: [{ token: A.warp, amount: 5n }] }));
  let sp = await sign(W, await payload(solver, { give: [{ token: A.warp, amount: 4n }], take: [{ token: A.usd, amount: 10n }] }));
  await reverts(A.v, V.abi, 'executeIntents', [[up, sp]], 'Unbalanced');
  // signed by someone else
  const forged = { payload: (await payload(me, { transfers: [{ to: F.account.address, token: A.usd, amount: 1n }] })) };
  forged.signature = (await sign(F, forged.payload)).signature;
  await reverts(A.v, V.abi, 'executeIntents', [[forged]], 'BadSignature');
  // expired
  const old = await sign(U, await payload(me, { deadline: (await now()) - 1n, transfers: [{ to: F.account.address, token: A.usd, amount: 1n }] }));
  await reverts(A.v, V.abi, 'executeIntents', [[old]], 'Expired');
  // nonce used once only
  const once = await sign(U, await payload(me, { transfers: [{ to: F.account.address, token: A.usd, amount: 1n }] }));
  await write(A.v, V.abi, 'executeIntents', [[once]], { wallet: X });
  await reverts(A.v, V.abi, 'executeIntents', [[once]], 'NonceUsed');
  assert.equal(await read(A.v, V.abi, 'isNonceFree', [me, once.payload.nonce]), false);
  // cancelled nonce
  const later = await payload(me, { transfers: [{ to: F.account.address, token: A.usd, amount: 1n }] });
  const signedLater = await sign(U, later);
  await write(A.v, V.abi, 'invalidateNonces', [later.nonce >> 8n, 1n << (later.nonce & 255n)], { wallet: U });
  await reverts(A.v, V.abi, 'executeIntents', [[signedLater]], 'NonceUsed');
  // a transfer to the zero account
  const zero = await sign(U, await payload(me, { transfers: [{ to: zeroAddress, token: A.usd, amount: 1n }] }));
  await reverts(A.v, V.abi, 'executeIntents', [[zero]], 'BadAccount');
  assert.equal(before - (await ledger(me, A.usd)), 1n, 'only the one valid transfer moved');
  await solvent('refusals');
  results.checks.refusals = 6;
});

test('inside a payload: what it takes can be transferred and withdrawn in the same batch; withdrawals run last', async () => {
  const me = U.account.address, solver = W.account.address;
  const f0 = await C.pub.getBalance({ address: F.account.address });
  // the user swaps 6 tUSD for 2 coins, sends 0.5 coin to X inside the ledger and withdraws 1.5 coin to F
  const up = await sign(U, await payload(me, {
    give: [{ token: A.usd, amount: parseEther('6') }], take: [{ token: NATIVE, amount: parseEther('2') }],
    transfers: [{ to: X.account.address, token: NATIVE, amount: parseEther('0.5') }],
    withdrawals: [{ token: NATIVE, amount: parseEther('1.5'), to: F.account.address, destination: 0, remoteRecipient: pad('0x0', { size: 32 }) }],
  }));
  const sp = await sign(W, await payload(solver, { give: [{ token: NATIVE, amount: parseEther('2') }], take: [{ token: A.usd, amount: parseEther('6') }] }));
  const x0 = await ledger(X.account.address, NATIVE);
  await write(A.v, V.abi, 'executeIntents', [[up, sp]], { wallet: X });
  assert.equal((await ledger(X.account.address, NATIVE)) - x0, parseEther('0.5'));
  assert.equal((await C.pub.getBalance({ address: F.account.address })) - f0, parseEther('1.5'));
  await solvent('transfers');
  results.checks.inPayload = 'ok';
});

test('bridge fee from msg.value: exactly the quoted fee, the rest back to the caller; not covered refused; a token fee refused', async () => {
  const me = U.account.address;
  await write(A.warp, ERC20, 'approve', [A.v, parseEther('3')], { wallet: U });
  await write(A.v, V.abi, 'deposit', [A.warp, parseEther('3'), me], { wallet: U });
  const fee = parseEther('0.01');
  await write(A.warp, Warp.abi, 'setFees', [fee, 0n, 0n, zeroAddress]);
  try {
    const p = await sign(U, await payload(me, { withdrawals: [{ token: A.warp, amount: parseEther('1'), to: zeroAddress, destination: DOMAIN_ID, remoteRecipient: to32(me) }] }));
    const x0 = await C.pub.getBalance({ address: X.account.address });
    const r = await write(A.v, V.abi, 'executeIntents', [[p]], { wallet: X, value: 3n * fee });
    assert.equal(await read(A.warp, Warp.abi, 'lastValue'), fee);
    assert.equal(x0 - (await C.pub.getBalance({ address: X.account.address })), fee + r.gasUsed * r.effectiveGasPrice, 'the caller paid the fee and gas only');
    const q = await sign(U, await payload(me, { withdrawals: [{ token: A.warp, amount: parseEther('1'), to: zeroAddress, destination: DOMAIN_ID, remoteRecipient: to32(me) }] }));
    await reverts(A.v, V.abi, 'executeIntents', [[q]], 'FeeNotCovered', { value: fee / 2n });
    await write(A.warp, Warp.abi, 'setFees', [0n, 1n, 0n, zeroAddress]);
    await reverts(A.v, V.abi, 'executeIntents', [[q]], 'RouteFee');
  } finally {
    await write(A.warp, Warp.abi, 'setFees', [0n, 0n, 0n, zeroAddress]);
  }
  await solvent('bridge fee');
  results.checks.bridgeFee = 'ok';
});

// ------------------------------------------------------------------ deposit addresses (1Click)

async function terms(over = {}) {
  return {
    tokenIn: A.usd, minAmountIn: parseEther('10'), tokenOut: NATIVE, minAmountOut: parseEther('3'), action: 0,
    to: F.account.address, destination: 0, remoteRecipient: pad('0x0', { size: 32 }), precommitment: 0n,
    refundTo: U.account.address, deadline: (await now()) + 1800n, quoteId: keccak256(toHex(`q${nonceSeq++}`)), ...over,
  };
}
const solverOffer = async (t, amountIn, amountOut, over = {}) => sign(W, await payload(W.account.address, { give: [{ token: t.tokenOut, amount: amountOut }], take: [{ token: t.tokenIn, amount: amountIn }], ...over }));
const emptyOffer = () => ({ payload: { signer: zeroAddress, nonce: 0n, deadline: 0n, give: [], take: [], transfers: [], withdrawals: [], memo: pad('0x0', { size: 32 }) }, signature: '0x' });

test('deposit address, pay out: funds sent before it exists; one call deploys it and settles at the solver offer; nothing left behind', async () => {
  const t = await terms();
  const at = await read(A.dep, D.abi, 'addressOf', [t]);
  assert.equal((await C.pub.getCode({ address: at })) ?? '0x', '0x', 'not deployed yet');
  await write(A.usd, ERC20, 'transfer', [at, parseEther('12')], { wallet: U });
  const f0 = await C.pub.getBalance({ address: F.account.address });
  const s0 = await ledger(W.account.address, A.usd);
  const offer = await solverOffer(t, parseEther('12'), parseEther('3.5'));
  const r = await write(A.dep, D.abi, 'execute', [t, offer], { wallet: X });
  assert.notEqual(await C.pub.getCode({ address: at }), '0x');
  assert.equal((await C.pub.getBalance({ address: F.account.address })) - f0, parseEther('3.5'), 'the recipient got the offer');
  assert.equal((await ledger(W.account.address, A.usd)) - s0, parseEther('12'), 'the solver got all of the deposit');
  assert.equal(await read(A.usd, ERC20, 'balanceOf', [at]), 0n);
  assert.equal(await C.pub.getBalance({ address: at }), 0n);
  assert.equal(await ledger(at, A.usd), 0n);
  assert.equal(await read(at, ACC.abi, 'done'), true);
  await solvent('pay out');
  results.gas.depositPay = r.gasUsed;
  results.checks.depositPay = 'ok';
});

test('deposit address, bridge out: the coin in, the bridged token out through its route to the remote recipient', async () => {
  const t = await terms({ tokenIn: NATIVE, minAmountIn: parseEther('1'), tokenOut: A.warp, minAmountOut: parseEther('0.0009'), action: 1, to: zeroAddress, destination: DOMAIN_ID, remoteRecipient: to32(X.account.address) });
  const at = await read(A.dep, D.abi, 'addressOf', [t]);
  await C.pub.waitForTransactionReceipt({ hash: await U.sendTransaction({ to: at, value: parseEther('10') }) });
  const offer = await solverOffer(t, parseEther('10'), parseEther('0.001'));
  const supply0 = await read(A.warp, ERC20, 'totalSupply');
  const r = await write(A.dep, D.abi, 'execute', [t, offer], { wallet: X });
  assert.equal(supply0 - (await read(A.warp, ERC20, 'totalSupply')), parseEther('0.001'), 'burned by the route for the other chain');
  const ev = r.logs.filter((l) => l.address.toLowerCase() === A.v.toLowerCase()).map((l) => { try { return decodeEventLog({ abi: V.abi, data: l.data, topics: l.topics }); } catch { return null; } }).find((e) => e && e.eventName === 'Withdrawn');
  assert.equal(ev.args.remoteRecipient.toLowerCase(), to32(X.account.address).toLowerCase());
  assert.equal(await C.pub.getBalance({ address: at }), 0n);
  await solvent('bridge out');
  results.gas.depositBridge = r.gasUsed;
  results.checks.depositBridge = 'ok';
});

test('deposit address, shield: a token in, the coin out deposited into the privacy pool with the precommitment; ragequit pays the refund address', async () => {
  const pre = 123456789n;
  const t = await terms({ minAmountIn: parseEther('5'), tokenOut: NATIVE, minAmountOut: parseEther('0.02'), action: 2, to: zeroAddress, precommitment: pre, refundTo: X.account.address });
  const at = await read(A.dep, D.abi, 'addressOf', [t]);
  await write(A.usd, ERC20, 'transfer', [at, parseEther('5')], { wallet: U });
  const offer = await solverOffer(t, parseEther('5'), parseEther('0.05'));
  const r = await write(A.dep, D.abi, 'execute', [t, offer], { wallet: X });
  const label = await read(A.pool, SP.abi, 'nonce');
  assert.equal((await read(A.pool, SP.abi, 'depositors', [label])).toLowerCase(), at.toLowerCase(), 'the deposit address is the depositor');
  assert.equal(await read(A.pool, SP.abi, 'values', [label]), parseEther('0.05'));
  assert.equal(await read(A.pool, SP.abi, 'precommitments', [label]), pre);
  assert.equal(await C.pub.getBalance({ address: at }), 0n);
  // the association set refuses it: the owner exits through the deposit address
  const x0 = await C.pub.getBalance({ address: X.account.address });
  const proof = { pA: [0n, 0n], pB: [[0n, 0n], [0n, 0n]], pC: [0n, 0n], pubSignals: [1n, 2n, parseEther('0.05'), label] };
  await write(at, ACC.abi, 'ragequit', [t, proof], { wallet: F });
  assert.equal((await C.pub.getBalance({ address: X.account.address })) - x0, parseEther('0.05'));
  // below the pool minimum the shield refuses and nothing settles
  const t2 = await terms({ minAmountIn: parseEther('1'), tokenOut: NATIVE, minAmountOut: 1n, action: 2, to: zeroAddress, precommitment: pre + 1n });
  const at2 = await read(A.dep, D.abi, 'addressOf', [t2]);
  await write(A.usd, ERC20, 'transfer', [at2, parseEther('1')], { wallet: U });
  await reverts(A.dep, D.abi, 'execute', [t2, await solverOffer(t2, parseEther('1'), parseEther('0.001'))], 'MinimumDepositAmount');
  await solvent('shield');
  results.gas.depositShield = r.gasUsed;
  results.checks.depositShield = 'ok';
});

test('deposit address, no swap needed: the same token in and out is bridged or paid without a solver', async () => {
  const t = await terms({ tokenIn: A.warp, minAmountIn: parseEther('0.5'), tokenOut: A.warp, minAmountOut: parseEther('0.5'), action: 1, to: zeroAddress, destination: DOMAIN_ID, remoteRecipient: to32(F.account.address) });
  const at = await read(A.dep, D.abi, 'addressOf', [t]);
  await write(A.warp, ERC20, 'transfer', [at, parseEther('0.5')], { wallet: U });
  const supply0 = await read(A.warp, ERC20, 'totalSupply');
  await write(A.dep, D.abi, 'execute', [t, emptyOffer()], { wallet: X });
  assert.equal(supply0 - (await read(A.warp, ERC20, 'totalSupply')), parseEther('0.5'));
  await solvent('no swap');
  results.checks.noSwap = 'ok';
});

test('deposit address guards: minimums, the offer must match, its own terms, once only; refunds of later deposits and after the deadline', async () => {
  const t = await terms({ minAmountIn: parseEther('10'), minAmountOut: parseEther('3') });
  const at = await read(A.dep, D.abi, 'addressOf', [t]);
  await write(A.usd, ERC20, 'transfer', [at, parseEther('8')], { wallet: U });
  await reverts(A.dep, D.abi, 'execute', [t, await solverOffer(t, parseEther('8'), parseEther('4'))], 'deposit below the minimum');
  await write(A.usd, ERC20, 'transfer', [at, parseEther('4')], { wallet: U });
  await reverts(A.dep, D.abi, 'execute', [t, await solverOffer(t, parseEther('12'), parseEther('2.9'))], 'below the minimum out');
  await reverts(A.dep, D.abi, 'execute', [t, await solverOffer(t, parseEther('11'), parseEther('4'))], 'offer for another amount');
  await reverts(A.dep, D.abi, 'execute', [t, await solverOffer({ ...t, tokenOut: A.warp }, parseEther('12'), parseEther('4'))], 'offer for other tokens');
  const extra = await solverOffer(t, parseEther('12'), parseEther('4'), { transfers: [{ to: W.account.address, token: NATIVE, amount: 1n }] });
  await reverts(A.dep, D.abi, 'execute', [t, extra], 'give one token and take one');
  // the deployed address accepts only its own terms
  await write(A.dep, D.abi, 'deploy', [t], { wallet: X });
  await reverts(at, ACC.abi, 'execute', [{ ...t, minAmountOut: 1n }, await solverOffer(t, parseEther('12'), parseEther('4'))], 'not the terms of this address');
  await reverts(at, ACC.abi, 'refund', [{ ...t, refundTo: X.account.address }], 'not the terms of this address');
  await reverts(A.dep, D.abi, 'refund', [t], 'not refundable before the deadline');
  // executed once
  await write(A.dep, D.abi, 'execute', [t, await solverOffer(t, parseEther('12'), parseEther('4'))], { wallet: X });
  await reverts(A.dep, D.abi, 'execute', [t, await solverOffer(t, parseEther('12'), parseEther('4'))], 'already executed');
  // a later deposit to a used address goes back to the refund address
  await write(A.usd, ERC20, 'transfer', [at, parseEther('2')], { wallet: U });
  const u0 = await read(A.usd, ERC20, 'balanceOf', [U.account.address]);
  await write(A.dep, D.abi, 'refund', [t], { wallet: X });
  assert.equal((await read(A.usd, ERC20, 'balanceOf', [U.account.address])) - u0, parseEther('2'));
  // an expired quote: everything it holds (the token and a stray coin) goes to the refund address
  const t2 = await terms({ deadline: (await now()) + 2n });
  const at2 = await read(A.dep, D.abi, 'addressOf', [t2]);
  await write(A.usd, ERC20, 'transfer', [at2, parseEther('20')], { wallet: U });
  await C.pub.waitForTransactionReceipt({ hash: await F.sendTransaction({ to: at2, value: parseEther('0.3') }) });
  // the test chain makes blocks on demand: let block time pass the deadline
  while ((await now()) <= t2.deadline) {
    await new Promise((r) => setTimeout(r, 1100));
    await C.pub.waitForTransactionReceipt({ hash: await X.sendTransaction({ to: X.account.address, value: 0n }) });
  }
  await reverts(A.dep, D.abi, 'execute', [t2, await solverOffer(t2, parseEther('20'), parseEther('5'))], 'expired');
  const uu0 = await read(A.usd, ERC20, 'balanceOf', [U.account.address]);
  const un0 = await C.pub.getBalance({ address: U.account.address });
  await write(A.dep, D.abi, 'refund', [t2], { wallet: X });
  assert.equal((await read(A.usd, ERC20, 'balanceOf', [U.account.address])) - uu0, parseEther('20'), 'token refunded');
  assert.equal((await C.pub.getBalance({ address: U.account.address })) - un0, parseEther('0.3'), 'stray coin refunded');
  assert.equal(await read(A.usd, ERC20, 'balanceOf', [at2]), 0n);
  assert.equal(await C.pub.getBalance({ address: at2 }), 0n);
  await solvent('guards');
  results.checks.depositGuards = 'ok';
});

test('ERC-1271: a deposit address signs only the payload it is executing at that moment', async () => {
  const t = await terms();
  const at = await read(A.dep, D.abi, 'addressOf', [t]);
  await write(A.dep, D.abi, 'deploy', [t], { wallet: X });
  assert.equal(await read(at, ACC.abi, 'isValidSignature', [keccak256('0x01'), '0x']), '0xffffffff');
  // nobody can push a payload in its name
  const p = await payload(at, { transfers: [{ to: F.account.address, token: A.usd, amount: 1n }] });
  await reverts(A.v, V.abi, 'executeIntents', [[{ payload: p, signature: '0x' }]], 'BadSignature');
  results.checks.erc1271 = 'only while executing';
});
