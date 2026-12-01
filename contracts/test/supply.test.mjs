import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEther, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain, oys } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, '..', 'results');
const art = (n) => JSON.parse(fs.readFileSync(path.join(HERE, '..', 'artifacts', `${n}.json`), 'utf8'));
let C;
const rows = [];

async function supplyAt(n) {
  let start = '0x';
  let sum = 0n;
  let count = 0;
  for (;;) {
    const page = await C.pub.request({ method: 'debug_accountRange', params: [toHex(n), start, 256, true, true, true] });
    for (const a of Object.values(page.accounts)) {
      sum += BigInt(a.balance);
      count++;
    }
    if (!page.next || /^(0x)?0*$/.test(page.next)) break;
    start = page.next;
  }
  accountsSeen.set(n, count);
  return sum;
}
const accountsSeen = new Map();

before(async () => {
  C = await startChain({ port: 32802, accounts: 3 });
});
after(async () => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'supply.json'), JSON.stringify(rows, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  if (C) await C.stop();
});

test('genesis supply is exactly the funded balances; every later block changes it by minus the burned base fee only', async () => {
  const [W, U] = C.wallets;
  const genesisSupply = await supplyAt(0);
  assert.equal(genesisSupply, 3n * 10n ** 24n, 'three accounts with 1,000,000 OYS each');
  const head = async () => BigInt(await C.pub.request({ method: 'eth_blockNumber' }));
  const start = await head();
  const txs = [];
  txs.push(await W.sendTransaction({ to: U.account.address, value: oys(5) }));
  const ms = art('OysBioMultiSender');
  const msHash = await W.deployContract({ abi: ms.abi, bytecode: ms.bytecode });
  txs.push(msHash);
  const msAddr = (await C.pub.waitForTransactionReceipt({ hash: msHash })).contractAddress;
  const recips = Array.from({ length: 20 }, () => privateKeyToAccount(generatePrivateKey()).address);
  txs.push(await W.writeContract({ address: msAddr, abi: ms.abi, functionName: 'disperseNativeEqual', args: ['0x' + '11'.repeat(32), recips, oys(0.1)], value: oys(2) }));
  const v = art('OysBioVesting');
  const now = Number((await C.pub.getBlock()).timestamp);
  const vHash = await W.deployContract({ abi: v.abi, bytecode: v.bytecode, args: [U.account.address, [BigInt(now - 1)]], value: oys(3) });
  txs.push(vHash);
  const vAddr = (await C.pub.waitForTransactionReceipt({ hash: vHash })).contractAddress;
  txs.push(await U.writeContract({ address: vAddr, abi: v.abi, functionName: 'release' }));
  const killer = '0x' + '73' + U.account.address.slice(2) + 'ff';
  txs.push(await W.sendTransaction({ data: killer, value: oys(1), gas: 100000n }));
  const receipts = [];
  for (const h of txs) receipts.push(await C.pub.waitForTransactionReceipt({ hash: h }));
  for (const r of receipts) assert.equal(r.status, 'success', `tx ${r.transactionHash} succeeded`);
  const end = receipts.reduce((m, r) => (r.blockNumber > m ? r.blockNumber : m), 0n);
  assert.ok(end <= (await head()));

  let prev = await supplyAt(Number(start));
  let burnedTotal = 0n;
  for (let n = Number(start) + 1; n <= Number(end); n++) {
    const b = await C.pub.getBlock({ blockNumber: BigInt(n) });
    const supply = await supplyAt(n);
    const burned = b.gasUsed * b.baseFeePerGas;
    rows.push({ block: n, txs: b.transactions.length, accounts: accountsSeen.get(n), gasUsed: b.gasUsed, baseFee: b.baseFeePerGas, burned, change: supply - prev });
    assert.equal(supply - prev, -burned, `block ${n}: supply change = -burned base fee`);
    burnedTotal += burned;
    prev = supply;
  }
  assert.equal(await supplyAt(Number(end)), genesisSupply - (await (async () => {
    let s = 0n;
    for (let n = 1; n <= Number(start); n++) {
      const b = await C.pub.getBlock({ blockNumber: BigInt(n) });
      s += b.gasUsed * b.baseFeePerGas;
    }
    return s;
  })()) - burnedTotal, 'supply now = genesis - everything burned');
  assert.equal(rows.reduce((n, r) => n + r.txs, 0), txs.length, 'every transaction of the mix was inside the summed blocks');
  assert.ok(burnedTotal > 0n);
  const empty = rows.find((r) => r.txs === 0);
  if (empty) assert.equal(empty.change, 0n);
});
