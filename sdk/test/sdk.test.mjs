import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testIp, fromIp } from './client-ip.mjs';
import { createPublicClient, createWalletClient, http, parseEther, parseUnits, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  oysbio, oysbioTestnet, oysbioChain, NETWORKS, EVM_VERSION, networkOf, createExplorerClient, ExplorerError,
  getSafeBlock, isSafe, waitForSafe, addChainParams, addOrSwitchChain,
} from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RPC = process.env.OYSBIO_RPC_URL || 'http://127.0.0.1:9545';
const EXPLORER = process.env.OYSBIO_EXPLORER_URL || 'http://127.0.0.1:4000';
const chain = oysbioChain('testnet', { rpcUrl: RPC, explorerUrl: EXPLORER });
const client = createPublicClient({ chain, transport: http() });
const explorer = createExplorerClient({ chain, fetch: fromIp(testIp()) });
const user = privateKeyToAccount(generatePrivateKey());

test('chain definitions', () => {
  assert.equal(oysbio.id, 69797);
  assert.equal(oysbioTestnet.id, 69798);
  assert.equal(oysbioTestnet.nativeCurrency.symbol, 'tOYS');
  assert.deepEqual(oysbio.rpcUrls.default.http, ['https://rpc.oys.bio']);
  assert.equal(oysbioTestnet.blockExplorers.default.apiUrl, 'https://explorer-testnet.oys.bio/api');
  assert.equal(chain.blockExplorers.default.apiUrl, `${EXPLORER}/testnet/api`);
  assert.equal(EVM_VERSION, 'paris');
  assert.equal(networkOf(69797).key, 'mainnet');
  assert.throws(() => networkOf(1), /not an OysBio network/);
  assert.equal(NETWORKS.testnet.wsUrl, 'wss://testnet-rpc.oys.bio/ws');
});

test('wallet parameters: https explorers only (MetaMask rule), add on 4902', async () => {
  const p = addChainParams(oysbioTestnet);
  assert.equal(p.chainId, '0x110a6');
  assert.deepEqual(p.blockExplorerUrls, ['https://explorer-testnet.oys.bio']);
  assert.equal(addChainParams(chain).blockExplorerUrls, undefined, 'http explorer left out');
  const calls = [];
  const provider = { request: async ({ method, params }) => { calls.push(method); if (method === 'wallet_switchEthereumChain') throw Object.assign(new Error('Unrecognized chain ID'), { code: 4902 }); return null; } };
  assert.equal(await addOrSwitchChain(provider, oysbioTestnet), 'added');
  assert.deepEqual(calls, ['wallet_switchEthereumChain', 'wallet_addEthereumChain']);
});

test('explorer client: stats, health, multisig, errors', async () => {
  const s = await explorer.stats();
  assert.equal(s.network.chainId, 69798);
  assert.equal((await explorer.health()).ok, true);
  const m = await explorer.multisig();
  assert.equal(m.available, true);
  assert.equal(m.version, '1.4.1');
  await assert.rejects(explorer.tx('0x' + '00'.repeat(32)), (e) => e instanceof ExplorerError && e.status === 404);
  const main = createExplorerClient({ chain: process.env.OYSBIO_MAINNET_EXPLORER_URL ? oysbio : oysbioChain('mainnet', { rpcUrl: 'http://127.0.0.1:8545', explorerUrl: EXPLORER }) });
  assert.equal((await main.faucet()).available, false, 'no faucet on mainnet');
  await assert.rejects(main.requestFaucet(user.address), (e) => e.status === 404);
});

let drip;
test('faucet: coins and test tokens for a new address, then refused for 24 h', async () => {
  const info = await explorer.faucet();
  assert.equal(info.available, true);
  drip = await explorer.requestFaucet(user.address);
  assert.equal(drip.ok, true);
  await client.waitForTransactionReceipt({ hash: drip.txHash });
  assert.equal(await client.getBalance({ address: user.address }), parseEther(info.amount));
  if (drip.token) {
    await client.waitForTransactionReceipt({ hash: drip.token.txHash });
    const bal = await client.readContract({ address: drip.token.address, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [user.address] });
    assert.equal(bal, parseUnits(info.token.amount, info.token.decimals));
  }
  await assert.rejects(explorer.requestFaucet(user.address), (e) => e.status === 429 && /24 hours/.test(e.message));
  await assert.rejects(explorer.requestFaucet('0x1234'), (e) => e.status === 400);
});

test('finality: waitForSafe returns once the block is Safe; the explorer agrees', async () => {
  const wallet = createWalletClient({ chain, account: user, transport: http() });
  const hash = await wallet.sendTransaction({ to: privateKeyToAccount(generatePrivateKey()).address, value: parseEther('0.02') });
  const seen = [];
  const r = await waitForSafe(client, { hash, onStatus: (s) => seen.push(s) });
  assert.deepEqual(seen, ['included', 'safe']);
  assert.equal(await isSafe(client, r), true);
  const safe = await getSafeBlock(client);
  assert.ok(safe.number >= r.blockNumber);
  let tx;
  for (let i = 0; i < 20; i++) {
    tx = await explorer.tx(hash).catch(() => null);
    if (tx && tx.finality && tx.finality.safe) break;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  assert.equal(tx.finality.safe, true);
});

test('CLI: chain, safe-block, wait-safe', () => {
  const run = (...a) => JSON.parse(execFileSync(process.execPath, [path.join(HERE, '..', 'bin', 'oysbio.mjs'), ...a, '--rpc', RPC, '--explorer', EXPLORER], { encoding: 'utf8' }));
  const c = run('chain', '--network', 'testnet');
  assert.equal(c.chainId, 69798);
  assert.equal(c.walletAddChain.chainId, '0x110a6');
  const b = run('safe-block');
  assert.ok(Number(b.number) > 0);
  const w = run('wait-safe', drip.txHash);
  assert.equal(w.safe, true);
});
