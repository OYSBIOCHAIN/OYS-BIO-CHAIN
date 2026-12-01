import fs from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ROOT, args, network, loadAccount, artifact } from './net.mjs';

const a = args();
const net = network('testnet', a.get('rpc'));
if (net.info.testnet !== true) throw new Error('Testnet only.');
const EXPLORER = a.get('explorer', 'http://127.0.0.1:4000/testnet');
const account = loadAccount(path.resolve(ROOT, 'keys/testnet/deployer'));
const pub = createPublicClient({ chain: net.chain, transport: http(net.rpc) });
const wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });
const A = artifact('Items1155');

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
}
const api = async (p) => {
  const r = await fetch(EXPLORER + '/api' + p);
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
  return r.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function send(fn, argsList) {
  const hash = await wallet.writeContract({ address: token, abi: A.abi, functionName: fn, args: argsList });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error(`${fn} failed`);
  return rc;
}
async function indexed(hash) {
  for (let i = 0; i < 90; i++) {
    try {
      const t = await api('/tx/' + hash);
      if (t && t.transfers && t.transfers.length) return t;
    } catch {}
    await sleep(1000);
  }
  throw new Error('explorer did not index ' + hash);
}

const me = account.address.toLowerCase();
const x = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();
const y = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();
const deployHash = await wallet.deployContract({ abi: A.abi, bytecode: A.bytecode });
const token = (await pub.waitForTransactionReceipt({ hash: deployHash })).contractAddress.toLowerCase();
console.log('Items1155 test contract:', token);

const mint = await send('mintBatch', [account.address, [1n, 2n, 3n], [100n, 50n, 7n]]);
const single = await send('safeTransferFrom', [account.address, x, 1n, 30n, '0x']);
const batch = await send('safeBatchTransferFrom', [account.address, y, [2n, 3n], [20n, 7n], '0x']);

const tMint = await indexed(mint.transactionHash);
const rows = (t) => t.transfers.map((r) => `${r.kind}|${r.from}|${r.to}|${r.tokenId}|${r.value}`).sort();
const Z = '0x0000000000000000000000000000000000000000';
check('mint batch: one row per id, from 0x0', JSON.stringify(rows(tMint)) === JSON.stringify([
  `ERC-1155|${Z}|${me}|1|100`, `ERC-1155|${Z}|${me}|2|50`, `ERC-1155|${Z}|${me}|3|7`].sort()), rows(tMint).join(' ; '));
const tSingle = await indexed(single.transactionHash);
check('safeTransferFrom (TransferSingle)', JSON.stringify(rows(tSingle)) === JSON.stringify([`ERC-1155|${me}|${x}|1|30`]), rows(tSingle).join(' ; '));
const tBatch = await indexed(batch.transactionHash);
check('safeBatchTransferFrom (TransferBatch)', JSON.stringify(rows(tBatch)) === JSON.stringify([`ERC-1155|${me}|${y}|2|20`, `ERC-1155|${me}|${y}|3|7`].sort()), rows(tBatch).join(' ; '));

const tok = await api('/token/' + token + '?tab=transfers');
const info = tok.token || tok;
check('token page: kind ERC-1155', info.kind === 'ERC-1155', String(info.kind));
const tr = tok.transfers || [];
check('token page: 6 transfer rows (3 mint + 1 single + 2 batch)', tr.length === 6, String(tr.length));

const hx = await api('/address/' + x);
const hy = await api('/address/' + y);
const holding = (h) => (h.holdings || []).find((r) => r.token === token);
check('holder x: 30 units (id 1)', holding(hx) && holding(hx).balance === '30', JSON.stringify(holding(hx) || null));
check('holder y: 27 units (ids 2 and 3)', holding(hy) && holding(hy).balance === '27', JSON.stringify(holding(hy) || null));
const onChain = await pub.readContract({ address: token, abi: A.abi, functionName: 'balanceOfBatch', args: [[x, y, y], [1n, 2n, 3n]] });
check('on-chain balances match', onChain.join(',') === '30,20,7', onChain.join(','));

const out = { date: new Date().toISOString(), network: 'testnet', token, txs: { mint: mint.transactionHash, single: single.transactionHash, batch: batch.transactionHash }, checks };
fs.mkdirSync(path.join(ROOT, 'contracts', 'results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'erc1155-explorer.json'), JSON.stringify(out, null, 2) + '\n');
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed} of ${checks.length} checks passed.`);
if (failed) process.exitCode = 1;
