import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getContractAddress, keccak256, encodePacked, parseEther, parseAbi, maxUint256, zeroAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from './devchain.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
const uni = (p) => {
  const j = require(p);
  return { abi: j.abi, bytecode: '0x' + String(j.bytecode || j.evm.bytecode.object).replace(/^0x/, '') };
};
const results = { startedAt: new Date().toISOString(), checks: {}, gas: {} };

let C;
let W;
let U;
async function deploy(a, args = [], wallet = W) {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', 'deploy');
  return r.contractAddress;
}
async function write(address, abi, functionName, args = [], { wallet = W, value = 0n, gas } = {}) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, value, ...(gas ? { gas } : {}) });
  const r = await C.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, 'success', functionName);
  return r;
}
const read = (address, abi, functionName, args = []) => C.pub.readContract({ address, abi, functionName, args });

before(async () => {
  C = await startChain({ port: 32800, accounts: 3 });
  [W, U] = C.wallets;
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'defi.json'), JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  if (C) await C.stop();
});

test('EVM rules: PUSH0, MCOPY and TSTORE are not available (London without Shanghai/Cancun); the PUSH1 equivalent works', async () => {
  const cases = { PUSH0: '0x5f5ff3', MCOPY: '0x6001600060005e00', TSTORE: '0x600160005d00', TLOAD: '0x60005c00', 'PUSH1 (control)': '0x60006000f3' };
  const out = {};
  for (const [name, code] of Object.entries(cases)) {
    const hash = await W.sendTransaction({ data: code, gas: 100000n });
    const r = await C.pub.waitForTransactionReceipt({ hash });
    out[name] = r.status;
  }
  results.checks.opcodes = out;
  assert.deepEqual(out, { PUSH0: 'reverted', MCOPY: 'reverted', TSTORE: 'reverted', TLOAD: 'reverted', 'PUSH1 (control)': 'success' });
});

test('ERC-20 + ERC-2612 permit, ERC-721 and ERC-1155 (OpenZeppelin 5.4.0) behave as the standards say', async () => {
  const P = art('PermitToken');
  const t = await deploy(P);
  await write(t, P.abi, 'transfer', [U.account.address, parseEther('10')]);
  assert.equal(await read(t, P.abi, 'balanceOf', [U.account.address]), parseEther('10'));
  const deadline = (await C.pub.getBlock()).timestamp + 3600n;
  const domain = { name: 'Permit Token', version: '1', chainId: C.chain.id, verifyingContract: t };
  const types = { Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] };
  const sig = await U.account.signTypedData({ domain, types, primaryType: 'Permit', message: { owner: U.account.address, spender: W.account.address, value: parseEther('3'), nonce: 0n, deadline } });
  const r = BigInt('0x' + sig.slice(2, 66));
  const s = BigInt('0x' + sig.slice(66, 130));
  await write(t, P.abi, 'permit', [U.account.address, W.account.address, parseEther('3'), deadline, parseInt(sig.slice(130, 132), 16), `0x${r.toString(16).padStart(64, '0')}`, `0x${s.toString(16).padStart(64, '0')}`]);
  await write(t, P.abi, 'transferFrom', [U.account.address, W.account.address, parseEther('3')]);
  assert.equal(await read(t, P.abi, 'balanceOf', [U.account.address]), parseEther('7'));

  const N = art('Items721');
  const n = await deploy(N);
  await write(n, N.abi, 'mint', [U.account.address]);
  assert.equal(await read(n, N.abi, 'ownerOf', [1n]), U.account.address);
  await write(n, N.abi, 'transferFrom', [U.account.address, W.account.address, 1n], { wallet: U });
  assert.equal(await read(n, N.abi, 'ownerOf', [1n]), W.account.address);
  const noReceiver = await deploy(art('RejectingRecipient'));
  await assert.rejects(C.pub.simulateContract({ address: n, abi: N.abi, functionName: 'mint', args: [noReceiver], account: W.account }), 'safeMint to a contract without onERC721Received reverts');

  const M = art('Items1155');
  const m = await deploy(M);
  await write(m, M.abi, 'mintBatch', [U.account.address, [1n, 2n, 3n], [10n, 20n, 30n]]);
  await write(m, M.abi, 'safeBatchTransferFrom', [U.account.address, W.account.address, [1n, 3n], [4n, 30n], '0x'], { wallet: U });
  const bal = await read(m, M.abi, 'balanceOfBatch', [[U.account.address, U.account.address, W.account.address, W.account.address], [1n, 3n, 1n, 3n]]);
  assert.deepEqual(bal, [6n, 0n, 4n, 30n]);
  await assert.rejects(C.pub.simulateContract({ address: m, abi: M.abi, functionName: 'mint', args: [noReceiver, 1n, 1n], account: W.account }), 'mint to a non-receiver contract reverts');
  results.checks.standards = 'ok';
});

test('Uniswap V2 as published (core 1.0.1, periphery 1.1.0-beta.0, WETH9): pairs, liquidity, swaps, the constant product', async () => {
  const WETH = uni('@uniswap/v2-periphery/build/WETH9.json');
  const Factory = uni('@uniswap/v2-core/build/UniswapV2Factory.json');
  const Pair = uni('@uniswap/v2-core/build/UniswapV2Pair.json');
  const Router = uni('@uniswap/v2-periphery/build/UniswapV2Router02.json');
  const S = art('SimpleToken');
  const weth = await deploy(WETH);
  const factory = await deploy(Factory, [W.account.address]);
  const router = await deploy(Router, [factory, weth]);
  const a = await deploy(S, ['Token A', 'TKA']);
  const b = await deploy(S, ['Token B', 'TKB']);
  for (const t of [a, b]) await write(t, S.abi, 'approve', [router, maxUint256]);
  const deadline = (await C.pub.getBlock()).timestamp + 3600n;
  const r1 = await write(router, Router.abi, 'addLiquidity', [a, b, parseEther('1000'), parseEther('4000'), 0n, 0n, W.account.address, deadline], { gas: 4_000_000n });
  results.gas.addLiquidityNewPair = r1.gasUsed;
  await write(router, Router.abi, 'addLiquidityETH', [a, parseEther('500'), 0n, 0n, W.account.address, deadline], { value: parseEther('50'), gas: 4_000_000n });
  const pairAB = await read(factory, Factory.abi, 'getPair', [a, b]);
  const [t0, t1] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  const predicted = getContractAddress({ opcode: 'CREATE2', from: factory, salt: keccak256(encodePacked(['address', 'address'], [t0, t1])), bytecode: Pair.bytecode });
  assert.equal(pairAB.toLowerCase(), predicted.toLowerCase(), 'pair address = CREATE2(init code hash)');
  const k0 = await (async () => {
    const [x, y] = await read(pairAB, Pair.abi, 'getReserves');
    return x * y;
  })();
  await write(a, S.abi, 'transfer', [U.account.address, parseEther('100')]);
  await write(a, S.abi, 'approve', [router, maxUint256], { wallet: U });
  const quote = await read(router, Router.abi, 'getAmountsOut', [parseEther('10'), [a, b]]);
  const before = await read(b, S.abi, 'balanceOf', [U.account.address]);
  // Fixed gas limits: a pair writes its cumulative prices only when the block second changes. The dev chain
  // (Clique period 0) can seal several blocks in one second, so an unpadded estimate taken in the pair's own
  // second (about 111k) falls short when the swap lands in the next second (about 150k) and runs out of gas.
  const r2 = await write(router, Router.abi, 'swapExactTokensForTokens', [parseEther('10'), quote[1], [a, b], U.account.address, deadline], { wallet: U, gas: 400_000n });
  results.gas.swapExactTokensForTokens = r2.gasUsed;
  assert.equal((await read(b, S.abi, 'balanceOf', [U.account.address])) - before, quote[1], 'received exactly the quote');
  const [x1, y1] = await read(pairAB, Pair.abi, 'getReserves');
  assert.ok(x1 * y1 >= k0, 'constant product never decreases (fees stay in the pool)');
  const r3 = await write(router, Router.abi, 'swapExactETHForTokens', [0n, [weth, a], U.account.address, deadline], { wallet: U, value: parseEther('1'), gas: 400_000n });
  results.gas.swapExactETHForTokens = r3.gasUsed;
  const oysBefore = await C.pub.getBalance({ address: U.account.address });
  const r4 = await write(router, Router.abi, 'swapTokensForExactETH', [parseEther('0.5'), parseEther('100'), [a, weth], U.account.address, deadline], { wallet: U, gas: 400_000n });
  const oysAfter = await C.pub.getBalance({ address: U.account.address });
  assert.equal(oysAfter - oysBefore + r4.gasUsed * r4.effectiveGasPrice, parseEther('0.5'), 'received exactly 0.5 OYS');
  const lp = await read(pairAB, Pair.abi, 'balanceOf', [W.account.address]);
  await write(pairAB, Pair.abi, 'approve', [router, lp]);
  await write(router, Router.abi, 'removeLiquidity', [a, b, lp, 0n, 0n, W.account.address, deadline]);
  assert.equal(await read(pairAB, Pair.abi, 'balanceOf', [W.account.address]), 0n);
  assert.equal(await read(pairAB, Pair.abi, 'totalSupply'), 1000n, 'only the locked minimum liquidity is left');
  results.checks.uniswapV2 = { pair: pairAB, quote: quote[1] };
});

async function inflationAttack(V) {
  const P = art('PermitToken');
  const asset = await deploy(P);
  const vault = await deploy(V, [asset]);
  await write(asset, P.abi, 'transfer', [U.account.address, parseEther('1000')]);
  const start = await read(asset, P.abi, 'balanceOf', [W.account.address]);
  await write(asset, P.abi, 'approve', [vault, maxUint256], { wallet: W });
  await write(vault, V.abi, 'deposit', [1n, W.account.address]);
  await write(asset, P.abi, 'transfer', [vault, parseEther('100')]);
  const preview = await read(vault, V.abi, 'previewDeposit', [parseEther('50')]);
  await write(asset, P.abi, 'approve', [vault, maxUint256], { wallet: U });
  await write(vault, V.abi, 'deposit', [parseEther('50'), U.account.address], { wallet: U });
  const victimShares = await read(vault, V.abi, 'balanceOf', [U.account.address]);
  assert.equal(victimShares, preview, 'previewDeposit told the depositor in advance what they would get');
  const victimCanRedeem = await read(vault, V.abi, 'previewRedeem', [victimShares]);
  const attackerShares = await read(vault, V.abi, 'balanceOf', [W.account.address]);
  await write(vault, V.abi, 'redeem', [attackerShares, W.account.address, W.account.address]);
  const attackerEnd = await read(asset, P.abi, 'balanceOf', [W.account.address]);
  const attackerLoss = start - attackerEnd;
  if (victimShares > 0n) {
    await write(vault, V.abi, 'redeem', [victimShares, U.account.address, U.account.address], { wallet: U });
    assert.equal(await read(vault, V.abi, 'balanceOf', [U.account.address]), 0n);
  }
  return { preview, victimShares, victimCanRedeem, attackerLoss };
}

test('ERC-4626 vault (OpenZeppelin 5.4.0): the donation attack never pays; with a decimals offset the victim keeps the deposit', async () => {
  const plain = await inflationAttack(art('Vault4626'));
  assert.equal(plain.preview, 0n, 'default vault: previewDeposit shows 0 shares before depositing');
  assert.ok(plain.attackerLoss > parseEther('24'), 'default vault: the attacker loses money, the attack does not pay');
  const offset = await inflationAttack(art('Vault4626Offset'));
  assert.ok(offset.victimShares > 0n, 'offset vault: the victim gets shares');
  assert.ok(offset.victimCanRedeem > parseEther('49.99'), 'offset vault: the victim keeps practically all of the 50');
  assert.ok(offset.attackerLoss > parseEther('49'), 'offset vault: the attacker loses about half of the donation');
  results.checks.erc4626 = {
    deposit: parseEther('50'), donation: parseEther('100'),
    defaultOffset: plain, decimalsOffset6: offset,
    note: 'Vaults on OysBio should use a decimals offset, or depositors a minimum-shares check (previewDeposit / ERC-4626 router).',
  };
});
