// Live tests against the public OysBio endpoints (mainnet and testnet). Read-only: no transaction, no faucet request.
// The only write is a sign-in (EIP-4361, any new key) on the testnet explorer, then a verification of a contract that
// is already verified exactly, which the explorer answers with 409 before compiling anything.
//   npm run test:live          (needs internet; at most 2 requests per second, as the API asks of programs without a key)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http, webSocket } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { oysbio, oysbioTestnet, NETWORKS, EVM_VERSIONS, createExplorerClient, getSafeBlock, isSafe, waitForSafe, addChainParams } from '../src/index.js';
import { verifyContract } from '../src/node.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let last = 0;
const polite = async (url, init) => {
  const wait = last + 600 - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  return fetch(url, init);
};

for (const [key, chain] of [['mainnet', oysbio], ['testnet', oysbioTestnet]]) {
  const client = createPublicClient({ chain, transport: http() });
  const x = createExplorerClient({ chain, fetch: polite });
  let recent;

  test(`${key}: the public RPC and WebSocket answer with the SDK's chain id`, async () => {
    assert.equal(await client.getChainId(), chain.id);
    const ws = createPublicClient({ chain, transport: webSocket() });
    assert.equal(await ws.getChainId(), chain.id);
    await ws.transport.getRpcClient().then((c) => c.close()).catch(() => {});
  });

  test(`${key}: viem multicall works through the chain's Multicall3`, async () => {
    const { address, blockCreated } = chain.contracts.multicall3;
    const abi = [{ type: 'function', name: 'getChainId', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }];
    const r = await client.multicall({ contracts: [{ address, abi, functionName: 'getChainId' }, { address, abi, functionName: 'getChainId' }] });
    assert.deepEqual(r.map((x) => x.status), ['success', 'success']);
    assert.equal(Number(r[0].result), chain.id);
    assert.ok((await client.getCode({ address, blockNumber: BigInt(blockCreated) })).length > 2, 'code exists at blockCreated');
  });

  test(`${key}: the explorer publishes the same network, RPC list and wallet parameters`, async () => {
    const s = await x.stats();
    assert.equal(s.network.chainId, chain.id);
    assert.equal(s.network.symbol, chain.nativeCurrency.symbol);
    assert.deepEqual(s.network.publicRpcUrls, NETWORKS[key].rpcUrls, 'SDK RPC list = explorer RPC list');
    assert.deepEqual(addChainParams(chain).rpcUrls, s.network.publicRpcUrls);
    assert.equal(s.network.blockPeriod, 3);
    const n = await x.networks();
    const me = n.networks.find((v) => v.chainId === chain.id);
    assert.ok(me && me.ready);
    assert.deepEqual(me.publicRpcUrls, NETWORKS[key].rpcUrls);
  });

  test(`${key}: Safe finality from the node agrees with the explorer`, async () => {
    const safe = await getSafeBlock(client);
    const head = await client.getBlockNumber();
    assert.ok(safe.number > 0n && safe.number <= head, `safe ${safe.number} head ${head}`);
    assert.ok(head - safe.number < 50n, 'the Safe block trails the head by a few blocks');
    const h = await x.health();
    assert.equal(h.ok, true);
    assert.ok(Math.abs(h.safeHead - Number(safe.number)) < 30);
    const t = await x.txs({ limit: 3 });
    recent = t.txs.find((r) => r.status === 1);
    assert.ok(recent, 'a recent successful transaction');
    const receipt = await client.getTransactionReceipt({ hash: recent.hash });
    assert.equal(await isSafe(client, receipt), true);
    const seen = [];
    const r = await waitForSafe(client, { hash: recent.hash, onStatus: (s) => seen.push(s) });
    assert.deepEqual(seen, ['included', 'safe']);
    assert.equal(r.transactionHash, recent.hash);
    const tx = await x.tx(recent.hash);
    assert.equal(tx.finality.safe, true);
  });

  test(`${key}: every read endpoint of the client answers`, async () => {
    const A = recent ? recent.from : '0x000000000000000000000000000000000000dead';
    const ok = async (label, p, check = (j) => j && typeof j === 'object') => {
      const j = await p;
      assert.ok(check(j), label);
      return j;
    };
    await ok('status', x.status(), (j) => j.network && j.network.chainId === chain.id);
    await ok('governance', x.governance(), (j) => 'available' in j);
    await ok('treasury', x.treasury({ page: 1 }), (j) => Array.isArray(j.rows) || j.available === false);
    await ok('charts', x.charts(), (j) => Array.isArray(j.daily));
    await ok('validators', x.validators(), (j) => j.consensus && j.consensus.validators >= 1);
    await ok('validatorPerformance', x.validatorPerformance({ window: '24h' }), (j) => j.window === '24h' && Array.isArray(j.validators));
    await ok('validatorVotes', x.validatorVotes({ page: 1 }), (j) => Array.isArray(j.votes));
    const b = await ok('blocks', x.blocks({ limit: 2 }), (j) => Array.isArray(j.blocks) && j.blocks.length === 2);
    await ok('block', x.block(b.blocks[1].number), (j) => j.number === b.blocks[1].number);
    await ok('pending', x.pending());
    await ok('address', x.address(A, { tab: 'txs' }), (j) => j.address === A.toLowerCase());
    await ok('accounts', x.accounts({ page: 1 }), (j) => Array.isArray(j.accounts) && j.accounts.length > 0);
    const tokens = await ok('tokens', x.tokens(), (j) => Array.isArray(j.tokens));
    if (tokens.tokens.length) await ok('token holders', x.token(tokens.tokens[0].address, { tab: 'holders' }), (j) => Array.isArray(j.holders));
    await ok('search', x.search(String(b.blocks[1].number)), (j) => j.type === 'block');
    const cs = await ok('contracts', x.contracts({ page: 1 }), (j) => Array.isArray(j.contracts) && j.contracts.length > 0);
    await ok('contract', x.contract(cs.contracts[0].address), (j) => j.address === cs.contracts[0].address && Array.isArray(j.abi));
    await ok('solcVersions', x.solcVersions(), (j) => j.versions.length > 10 && EVM_VERSIONS.every((v) => j.evmVersions.includes(v)));
    await ok('multisend', x.multisend(), (j) => j.available === true);
    await ok('multisig', x.multisig(), (j) => j.available === true && j.version === '1.4.1');
    await ok('faucet', x.faucet(), (j) => j.available === (key === 'testnet'));
    await ok('swap', x.swap(), (j) => j.enabled === true && /^0x[0-9a-f]{40}$/.test(j.router));
    await ok('swapTrades', x.swapTrades({ limit: 5 }), (j) => Array.isArray(j.trades));
    await ok('swapAccount', x.swapAccount(A), (j) => j.balances && typeof j.balances === 'object');
    await ok('market', x.market(), (j) => j.enabled === true);
    await ok('marketHeld', x.marketHeld(A), (j) => Array.isArray(j.nfts));
    await ok('staking', x.staking(), (j) => 'enabled' in j);
    await ok('mining', x.mining(), (j) => 'enabled' in j);
    await ok('bridge', x.bridge(), (j) => j.enabled === (key === 'testnet'));
    await ok('intents', x.intents(), (j) => j.enabled === (key === 'testnet'));
    await ok('privacy', x.privacy(), (j) => j.available === (key === 'testnet'));
    if (key === 'testnet') {
      const sw = await x.swap();
      const pair = sw.pairs.find((p) => !p.empty);
      if (pair) await ok('swapCandles', x.swapCandles({ pair: pair.address, interval: 3600, limit: 10 }), (j) => Array.isArray(j.candles));
      await ok('privacyEvents', x.privacyEvents(), (j) => Array.isArray(j.deposits));
      await ok('miningRecent', x.miningRecent());
      await ok('bridgeAccount', x.bridgeAccount(A), (j) => Array.isArray(j.transfers));
    }
    await assert.rejects(x.tx('0x' + '00'.repeat(32)), (e) => e.status === 404);
  });
}

test('testnet: sign-in with a new key and the verification path (an exact match already there counts as done)', async () => {
  const chain = oysbioTestnet;
  const x = createExplorerClient({ chain, fetch: polite });
  const cs = await x.contracts({ page: 1 });
  const exact = cs.contracts.find((c) => c.match === 'exact');
  assert.ok(exact, 'an exactly verified contract on the testnet');
  const account = privateKeyToAccount(generatePrivateKey());
  const r = await verifyContract({ explorer: x, account, address: exact.address, contract: 'src/Box.sol:Box', buildInfoDir: path.join(HERE, 'fixtures', 'foundry') });
  assert.deepEqual(r, { ok: true, address: exact.address, match: 'exact', alreadyVerified: true });
  assert.equal((await x.me()).address, account.address.toLowerCase(), 'signed in as the new key');
  await x.signOut();
  assert.equal((await x.me()).address, null, 'signed out');
});

test('CLI against the public endpoints: chain, safe-block, wait-safe', async () => {
  const run = (...a) => {
    const r = spawnSync(process.execPath, [path.join(HERE, '..', 'bin', 'oysbio.mjs'), ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const c = run('chain', '--network', 'testnet');
  assert.equal(c.chainId, 69798);
  assert.deepEqual(c.rpc, ['https://testnet-rpc.oys.bio']);
  const b = run('safe-block', '--network', 'mainnet');
  assert.ok(Number(b.number) > 0);
  const t = await createExplorerClient({ chain: oysbioTestnet, fetch: polite }).txs({ limit: 1 });
  const w = run('wait-safe', t.txs[0].hash);
  assert.equal(w.safe, true);
});
