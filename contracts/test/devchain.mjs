import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, defineChain, http, parseEther, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', process.platform === 'win32' ? 'oysbio.exe' : 'oysbio-linux-amd64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startChain({ accounts = 6, port = 32780, chainId = 69789, genesis: prepared = null, validatorKey: givenKey = null, keys: givenKeys = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oysbio-contracts-'));
  const validatorKey = givenKey || generatePrivateKey();
  const validator = privateKeyToAccount(validatorKey);
  const keys = givenKeys || Array.from({ length: accounts }, () => generatePrivateKey());
  const alloc = {};
  for (const k of keys) alloc[privateKeyToAccount(k).address.slice(2).toLowerCase()] = { balance: (10n ** 6n * 10n ** 18n).toString() };
  const genesis = {
    config: {
      chainId, homesteadBlock: 0, eip150Block: 0, eip155Block: 0, eip158Block: 0, byzantiumBlock: 0, constantinopleBlock: 0,
      petersburgBlock: 0, istanbulBlock: 0, muirGlacierBlock: 0, berlinBlock: 0, londonBlock: 0, arrowGlacierBlock: 0, grayGlacierBlock: 0,
      clique: { period: 0, epoch: 30000, fallbackDelay: 6 },
    },
    nonce: '0x0', timestamp: toHex(Math.floor(Date.now() / 1000) - 60),
    extraData: '0x' + '0'.repeat(64) + validator.address.slice(2).toLowerCase() + '0'.repeat(130),
    gasLimit: toHex(30_000_000), difficulty: '0x1', mixHash: '0x' + '0'.repeat(64), coinbase: '0x' + '0'.repeat(40), alloc,
  };
  fs.writeFileSync(path.join(dir, 'genesis.json'), JSON.stringify(prepared || genesis));
  execFileSync(BIN, ['init', '--datadir', dir, path.join(dir, 'genesis.json')], { stdio: 'pipe' });
  fs.writeFileSync(path.join(dir, 'pw.txt'), 'test');
  fs.writeFileSync(path.join(dir, 'key.hex'), validatorKey.slice(2));
  execFileSync(BIN, ['account', 'import', '--datadir', dir, '--password', path.join(dir, 'pw.txt'), path.join(dir, 'key.hex')], { stdio: 'pipe' });
  fs.rmSync(path.join(dir, 'key.hex'));
  const log = fs.openSync(path.join(dir, 'node.log'), 'a');
  const proc = spawn(BIN, [
    '--datadir', dir, '--networkid', String(chainId), '--nodiscover', '--maxpeers', '0', '--port', '0', '--ipcdisable',
    '--authrpc.port', String(port + 1), '--http', '--http.addr', '127.0.0.1', '--http.port', String(port), '--http.api', 'eth,net,web3,debug',
    '--syncmode', 'full', '--gcmode', 'archive', '--snapshot=false',
    '--mine', '--miner.etherbase', validator.address, '--miner.gaslimit', '30000000', '--miner.gasprice', '1000000000',
    '--unlock', validator.address, '--password', path.join(dir, 'pw.txt'), '--allow-insecure-unlock', '--verbosity', '3',
  ], { stdio: ['ignore', log, log], windowsHide: true });
  const url = `http://127.0.0.1:${port}`;
  const chain = defineChain({
    id: chainId, name: 'OysBio test chain', nativeCurrency: { name: 'OYS', symbol: 'OYS', decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const pub = createPublicClient({ chain, transport: http(url), pollingInterval: 100 });
  const waitReceipt = pub.waitForTransactionReceipt.bind(pub);
  pub.waitForTransactionReceipt = async (args) => {
    const r = await waitReceipt(args);
    for (let i = 0; i < 200 && BigInt(await pub.request({ method: 'eth_blockNumber' })) < r.blockNumber; i++) await sleep(25);
    return r;
  };
  for (let i = 0; ; i++) {
    try {
      await pub.getBlockNumber();
      break;
    } catch (e) {
      if (i > 200) throw new Error(`test chain did not start: ${fs.readFileSync(path.join(dir, 'node.log'), 'utf8').slice(-2000)}`);
      await sleep(150);
    }
  }
  const wallets = keys.map((k) => createWalletClient({ account: privateKeyToAccount(k), chain, transport: http(url) }));
  await wallets[0].sendTransaction({ to: wallets[0].account.address, value: 0n });
  for (let i = 0; ; i++) {
    try {
      if ((await pub.getBlockNumber()) > 0n) {
        await pub.request({ method: 'eth_getTransactionReceipt', params: ['0x' + '0'.repeat(64)] });
        break;
      }
    } catch (e) {
      if (i > 300) throw e;
    }
    await sleep(100);
  }
  return {
    url, chain, pub, wallets, keys, dir,
    async stop() {
      proc.kill();
      await new Promise((r) => (proc.exitCode != null ? r() : proc.once('exit', r)));
      await sleep(300);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
      }
    },
  };
}

export const oys = (x) => parseEther(String(x));
