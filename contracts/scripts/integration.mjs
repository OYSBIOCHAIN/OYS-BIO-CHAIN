import fs from 'node:fs';
import path from 'node:path';
import { formatEther, formatUnits, parseEther, parseUnits } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ROOT, args, network, loadAccount, wallet, readRegistry, artifact } from './net.mjs';
import { checkRows, parseList, planBatches, callFor, batchIdOf, checkReceipt, explainRevert } from '../../explorer/web/src/lib/multisend-core.js';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
if (!net.info.testnet) throw new Error('Integration tests send real transactions: testnets only.');
const LARGE = Number(a.get('large', 1000));
const explorer = String(a.get('explorer', 'http://127.0.0.1:4000') ).replace(/\/$/, '') + `/${net.name}`;
const reg = readRegistry(net);
const MS = reg.contracts.OysBioMultiSender;
const TUSD = reg.testTokens && reg.testTokens.TUSD;
if (!MS || !TUSD) throw new Error('Deploy first: node scripts/deploy.mjs --network testnet --test-token');
const msAbi = artifact('OysBioMultiSender').abi;
const tAbi = artifact('MockERC20').abi;
const sender = loadAccount(path.join(ROOT, 'keys', net.name, 'deployer'));
const w = wallet(net, sender);
const pub = net.pub;
const job = `it-${Date.now()}`;
const results = { network: net.name, chainId: net.info.chainId, contract: MS.address, token: TUSD.address, sender: sender.address, startedAt: new Date().toISOString(), checks: [], runs: [], gas: [] };
const fresh = (n) => Array.from({ length: n }, () => privateKeyToAccount(generatePrivateKey()).address);
let failures = 0;

function check(name, ok, detail = '') {
  results.checks.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 160)}]` : ''}`);
}
const block = await pub.getBlock();
const gasPrice = await pub.getGasPrice();
results.blockGasLimit = Number(block.gasLimit);
results.gasPriceWei = Number(gasPrice);
console.log(`${net.info.name}: block gas limit ${block.gasLimit}, gas price ${formatUnits(gasPrice, 9)} gwei, contract ${MS.address}`);

async function run(label, { native, mode, rows: input, decimals, equalAmount, maxBlockShare = 0.5 }) {
  const t0 = Date.now();
  const token = native ? null : TUSD.address;
  const c = checkRows(input, { mode, decimals, equalAmount, contract: MS.address, token, sender: sender.address });
  if (!c.ok) throw new Error(`${label}: list has errors: ${c.rows.filter((r) => r.errors.length).map((r) => r.errors.join('/')).slice(0, 3)}`);
  const rows = c.rows;
  if (!native) {
    const allowance = await pub.readContract({ address: token, abi: tAbi, functionName: 'allowance', args: [sender.address, MS.address] });
    if (allowance < c.total) {
      const h = await w.writeContract({ address: token, abi: tAbi, functionName: 'approve', args: [MS.address, c.total] });
      const r = await pub.waitForTransactionReceipt({ hash: h });
      check(`${label}: approve exactly ${formatUnits(c.total, decimals)} tUSD`, r.status === 'success', h);
    }
  }
  const estimate = (s, e) => {
    const call = callFor({ native, mode, token, rows, start: s, end: e, batchId: batchIdOf(job + label, 0) });
    return pub.estimateGas({ account: sender, to: MS.address, data: call.data, value: call.value });
  };
  const plan = await planBatches({ count: rows.length, estimate, blockGasLimit: block.gasLimit, maxBlockShare, headroom: 1.2 });
  const out = { label, recipients: rows.length, total: c.total.toString(), batches: [] };
  for (const b of plan) {
    const id = batchIdOf(job + label, b.index);
    const call = callFor({ native, mode, token, rows, start: b.start, end: b.end, batchId: id });
    const hash = await w.sendTransaction({ to: MS.address, data: call.data, value: call.value, gas: b.gasLimit });
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 120000 });
    const ok = checkReceipt(r, { contract: MS.address, batchId: id, sender: sender.address, token, count: call.count, total: call.total });
    out.batches.push({ index: b.index, recipients: call.count, hash, block: Number(r.blockNumber), gasEstimate: Number(b.gasEstimate), gasLimit: Number(b.gasLimit), gasUsed: Number(r.gasUsed), fee: formatEther(r.gasUsed * r.effectiveGasPrice), status: ok.ok ? 'confirmed' : `failed: ${ok.reason}` });
    if (!ok.ok) break;
  }
  out.seconds = (Date.now() - t0) / 1000;
  results.runs.push(out);
  const allOk = out.batches.length === plan.length && out.batches.every((x) => x.status === 'confirmed');
  check(`${label}: ${rows.length} recipients in ${plan.length} transaction(s), every batch confirmed with its own hash`, allOk && new Set(out.batches.map((x) => x.hash)).size === plan.length,
    out.batches.map((x) => `${x.recipients}@${x.gasUsed}`).join(' '));
  let wrong = 0;
  for (const r of rows) {
    const got = native ? await pub.getBalance({ address: r.address }) : await pub.readContract({ address: token, abi: tAbi, functionName: 'balanceOf', args: [r.address] });
    if (got !== r.value) wrong++;
  }
  check(`${label}: every recipient received exactly its amount`, wrong === 0, wrong ? `${wrong} wrong` : `${rows.length} checked`);
  return { out, rows };
}

const rowsOf = (addrs, amounts) => addrs.map((ad, i) => ({ address: ad, amount: amounts ? amounts[i] : '' }));

console.log('happy paths');
const nEq = await run('native-equal', { native: true, mode: 'equal', rows: rowsOf(fresh(25)), decimals: 18, equalAmount: '0.5' });
await run('native-variable', { native: true, mode: 'custom', rows: rowsOf(fresh(25), Array.from({ length: 25 }, (_, i) => String((i + 1) * 0.01))), decimals: 18 });
const tEq = await run('token-equal', { native: false, mode: 'equal', rows: rowsOf(fresh(25)), decimals: 6, equalAmount: '12.5' });
await run('token-variable', { native: false, mode: 'custom', rows: rowsOf(fresh(25), Array.from({ length: 25 }, (_, i) => String(1 + i / 4))), decimals: 6 });
const allowanceLeft = await pub.readContract({ address: TUSD.address, abi: tAbi, functionName: 'allowance', args: [sender.address, MS.address] });
check('allowance fully used: exact approvals leave 0', allowanceLeft === 0n, allowanceLeft);

console.log('rejected input');
const bad = checkRows(parseList(`0x000000000000000000000000000000000000dEaD,1\nnot-an-address,1\n0x0000000000000000000000000000000000000000,1\n${MS.address},1\n0x000000000000000000000000000000000000dead,2\n0x8617E340B3D01FA5F11F306F4090FD50E238070D,0`), { mode: 'custom', decimals: 18, contract: MS.address });
check('page checks: invalid, zero, contract, duplicate and zero-amount rows are flagged', bad.invalidCount === 5 && !bad.ok, bad.rows.map((r) => r.errors[0] || 'ok').join(' | '));
async function revertName(fn, argsList, value = 0n, account = sender) {
  try {
    await pub.simulateContract({ address: MS.address, abi: msAbi, functionName: fn, args: argsList, value, account });
    return null;
  } catch (e) {
    let x = e;
    while (x && !x.data && x.cause) x = x.cause;
    return x && x.data && x.data.errorName ? x.data.errorName : e.shortMessage || 'reverted';
  }
}
const two = fresh(2);
check('on chain: zero address refused (InvalidRecipient)', (await revertName('disperseNativeEqual', [batchIdOf(job, 90), [two[0], '0x0000000000000000000000000000000000000000'], parseEther('1')], parseEther('2'))) === 'InvalidRecipient');
check('on chain: zero amount refused (ZeroAmount)', (await revertName('disperseNativeVariable', [batchIdOf(job, 91), two, [parseEther('1'), 0n]], parseEther('1'))) === 'ZeroAmount');
check('on chain: wrong OYS value refused (ValueMismatch)', (await revertName('disperseNativeEqual', [batchIdOf(job, 92), two, parseEther('1')], parseEther('1'))) === 'ValueMismatch');
check('on chain: token allowance too low (InsufficientAllowance)', (await revertName('disperseTokenEqual', [batchIdOf(job, 93), TUSD.address, two, 1n])) === 'InsufficientAllowance');
const poor = privateKeyToAccount(generatePrivateKey());
check('on chain: token balance too low (InsufficientBalance)', (await revertName('disperseTokenEqual', [batchIdOf(job, 94), TUSD.address, two, 1n], 0n, poor)) === 'InsufficientBalance');
const rich = await pub.getBalance({ address: sender.address });
let nativeShort = '';
try {
  await pub.estimateGas({ account: sender, to: MS.address, value: rich + 1n, data: callFor({ native: true, mode: 'equal', rows: [{ address: two[0], value: rich + 1n }], start: 0, end: 1, batchId: batchIdOf(job, 95) }).data });
} catch (e) {
  nativeShort = e.shortMessage || e.message;
}
check('native OYS above the wallet balance is refused before sending', /insufficient funds|exceeds the balance/i.test(nativeShort), nativeShort.slice(0, 80));

console.log(`large lists (${LARGE} recipients)`);
const large = await run('native-large', { native: true, mode: 'equal', rows: rowsOf(fresh(LARGE)), decimals: 18, equalAmount: '0.001' });
await run('token-large', { native: false, mode: 'custom', rows: rowsOf(fresh(LARGE), Array.from({ length: LARGE }, (_, i) => String(1 + (i % 7)))), decimals: 6 });
check('large native list split into several transactions by gas, each within half a block', large.out.batches.length >= 2 && large.out.batches.every((b) => b.gasLimit <= Number(block.gasLimit) / 2), large.out.batches.map((b) => b.recipients).join('+'));

console.log('gas benchmarks');
for (const n of [1, 10, 50, 100, 200]) {
  for (const [kind, native] of [['native', true], ['tUSD', false]]) {
    for (const holders of ['new', 'existing']) {
      const addrs = holders === 'new' ? fresh(n) : (native ? nEq : tEq).rows.slice(0, Math.min(n, 25)).map((r) => r.address);
      if (holders === 'existing' && n > 25) continue;
      const amount = native ? parseEther('0.0001') : 1n;
      const rows = addrs.map((ad) => ({ address: ad, value: amount }));
      if (!native) {
        const h = await w.writeContract({ address: TUSD.address, abi: tAbi, functionName: 'approve', args: [MS.address, amount * BigInt(rows.length)] });
        await pub.waitForTransactionReceipt({ hash: h });
      }
      const call = callFor({ native, mode: 'equal', token: native ? null : TUSD.address, rows, start: 0, end: rows.length, batchId: batchIdOf(job + 'gas', n) });
      const hash = await w.sendTransaction({ to: MS.address, data: call.data, value: call.value });
      const r = await pub.waitForTransactionReceipt({ hash });
      results.gas.push({ asset: kind, recipients: rows.length, holders, gasUsed: Number(r.gasUsed), perRecipient: Math.round(Number(r.gasUsed) / rows.length), feeOYS: formatEther(r.gasUsed * r.effectiveGasPrice), hash });
      console.log(`  ${kind} ${holders} x${rows.length}: ${r.gasUsed} gas (${Math.round(Number(r.gasUsed) / rows.length)}/recipient)`);
    }
  }
}

console.log('explorer indexing');
const firstNative = results.runs.find((r) => r.label === 'native-equal').batches[0];
const firstToken = results.runs.find((r) => r.label === 'token-equal').batches[0];
const getJson = async (p) => (await fetch(explorer + '/api' + p)).json();
let txv = null;
for (let i = 0; i < 60; i++) {
  txv = await getJson(`/tx/${firstNative.hash}`).catch(() => null);
  if (txv && txv.hash) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const names = (txv && txv.logs ? txv.logs : []).map((l) => (l.decoded && (l.decoded.name || l.decoded.event)) || '?');
check('explorer: batch transaction indexed with decoded Dispersed and BatchDispersed events', names.filter((n) => /Dispersed$/.test(n)).length === 26, names.slice(0, 3).join(','));
const rec = nEq.rows[0].address;
const addr = await getJson(`/address/${rec}?tab=internal`).catch(() => null);
const chainBal = await pub.getBalance({ address: rec });
const fromMs = addr && (addr.internals || []).filter((x) => x.from.toLowerCase() === MS.address.toLowerCase());
check('explorer: recipient page shows the balance and the OYS transfers from Multi-Send', addr && BigInt(addr.balance || 0) === chainBal && fromMs.length >= 1 && fromMs.some((x) => BigInt(x.value) === parseEther('0.5')),
  addr && `${addr.balance} wei, ${fromMs.length} transfer(s) from the contract`);
const tok = await getJson(`/tx/${firstToken.hash}`).catch(() => null);
check('explorer: token batch shows the tUSD transfers', tok && (tok.tokenTransfers || tok.transfers || []).length === 25, tok && (tok.tokenTransfers || tok.transfers || []).length);

results.finishedAt = new Date().toISOString();
results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.mkdirSync(path.join(ROOT, 'contracts', 'results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', `${net.name}-integration.json`), JSON.stringify(results, null, 2));
console.log(`${results.passed} of ${results.total} checks passed; results in contracts/results/${net.name}-integration.json`);
process.exit(failures ? 1 : 0);
