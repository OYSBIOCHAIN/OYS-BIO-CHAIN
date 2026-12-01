import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http, encodeFunctionData, decodeFunctionResult, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { oysbioChain, createExplorerClient, waitForSafe } from '../src/index.js';
import { testIp, fromIp } from './client-ip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RPC = process.env.OYSBIO_RPC_URL || 'http://127.0.0.1:9545';
const EXPLORER = process.env.OYSBIO_EXPLORER_URL || 'http://127.0.0.1:4000';
const chain = oysbioChain('testnet', { rpcUrl: RPC, explorerUrl: EXPLORER });
const client = createPublicClient({ chain, transport: http() });
const explorer = createExplorerClient({ chain, fetch: fromIp(testIp()) });
const results = { startedAt: new Date().toISOString(), checks: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 160)}]` : ''}`);
};
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, ...opts });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oysbio-template-'));
fs.cpSync(path.join(ROOT, 'templates', 'foundry'), dir, { recursive: true });
console.log(`template copied to ${dir}`);
try {
  sh('forge', ['install', 'foundry-rs/forge-std@v1.17.0', 'OpenZeppelin/openzeppelin-contracts@v5.4.0', '--no-git', '--shallow'], { cwd: dir });
  check('forge install: forge-std v1.17.0, OpenZeppelin v5.4.0 (pinned in the docs)', fs.existsSync(path.join(dir, 'lib', 'openzeppelin-contracts', 'contracts', 'token', 'ERC20', 'ERC20.sol')));
  const build = sh('forge', ['build'], { cwd: dir });
  check('forge build with evm_version = "paris"', /Compiler run successful|No files changed/.test(build), build.split('\n').filter(Boolean).slice(-1)[0]);
  const t = sh('forge', ['test'], { cwd: dir });
  const m = t.match(/(\d+) tests passed, (\d+) failed/);
  check('forge test: all template tests pass', m && m[2] === '0', m ? m[0] : t.slice(-200));
  const art = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'MyToken.sol', 'MyToken.json'), 'utf8'));
  check('compiled runtime code has no PUSH0 (0x5f) opcode', !hasPush0(art.deployedBytecode.object));

  const key = generatePrivateKey();
  const acct = privateKeyToAccount(key);
  const drip = await explorer.requestFaucet(acct.address);
  await client.waitForTransactionReceipt({ hash: drip.txHash });
  check('faucet funded a new deployer key', (await client.getBalance({ address: acct.address })) > 0n, drip.txHash);

  const env = { ...process.env, PRIVATE_KEY: key, OYSBIO_TESTNET_RPC: RPC, TOKEN_NAME: 'Template Token', TOKEN_SYMBOL: 'TPL', TOKEN_SUPPLY: '500000' };
  const out = sh('forge', ['script', 'script/Deploy.s.sol', '--rpc-url', 'oysbio_testnet', '--broadcast', '--slow'], { cwd: dir, env });
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'broadcast', 'Deploy.s.sol', String(chain.id), 'run-latest.json'), 'utf8'));
  const token = run.transactions.find((x) => x.transactionType === 'CREATE').contractAddress;
  const hash = run.receipts[0].transactionHash;
  check('forge script deployed MyToken on the testnet', /MyToken deployed at/.test(out) && /^0x[0-9a-fA-F]{40}$/.test(token), token);
  const receipt = await waitForSafe(client, { hash });
  check('deployment is final (Safe)', receipt.status === 'success', `block ${receipt.blockNumber}`);

  const v = JSON.parse(sh(process.execPath, [path.join(ROOT, 'sdk', 'bin', 'oysbio.mjs'), 'verify', token, 'src/MyToken.sol:MyToken', '--build-info', 'out/build-info', '--rpc', RPC, '--explorer', EXPLORER], { cwd: dir, env: { ...process.env, OYSBIO_PRIVATE_KEY: key } }));
  check('oysbio verify: exact match on the explorer', v.ok && v.match === 'exact', JSON.stringify(v));
  const c = await explorer.contract(token);
  check('explorer shows the verified source and ABI', c.name === 'MyToken' && c.match === 'exact' && Array.isArray(c.abi) && c.abi.some((x) => x.name === 'permit'), `${c.name} ${c.compiler}`);
  const abi = parseAbi(['function totalSupply() view returns (uint256)', 'function symbol() view returns (string)']);
  const ts = await explorer.call({ to: token, data: encodeFunctionData({ abi, functionName: 'totalSupply' }) });
  check('read through the explorer API: totalSupply = 500,000 TPL', decodeFunctionResult({ abi, functionName: 'totalSupply', data: ts.result }) === 500000n * 10n ** 18n);
  results.token = token;
} catch (e) {
  check(`flow: ${e.message.split('\n')[0]}`, false, (e.stderr || '').toString().slice(-400));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

function hasPush0(hex) {
  const b = Buffer.from(hex.replace(/^0x/, ''), 'hex');
  for (let i = 0; i < b.length; i++) {
    const op = b[i];
    if (op === 0x5f) return true;
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
    if (op === 0xfe) break;
  }
  return false;
}

results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.mkdirSync(path.join(ROOT, 'sdk', 'results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'sdk', 'results', 'template-e2e.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.passed} of ${results.total} checks passed`);
process.exit(failures ? 1 : 0);
