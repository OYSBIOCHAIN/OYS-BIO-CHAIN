// Rehearsal of the Mainnet programs deployment: the exact deploy script runs against a local OysBio node
// with the Mainnet chain ID (69797) but its own genesis, a throwaway deployer key and a copy of the Mainnet
// registry, then the independent checker reads every parameter and role back from the chain. Nothing
// touches OysBio Mainnet: the script refuses a non-local RPC and the Mainnet genesis in rehearsal mode.
//   node test/mainnet-programs-rehearsal.mjs        (from contracts/)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startChain } from './devchain.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const results = [];
const check = (name, ok, note = '') => {
  results.push({ name, ok: !!ok, note });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`);
};
const node = (args, env = {}) => spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 600000 });

const C = await startChain({ chainId: 69797, port: 32850, accounts: 2 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oys-rehearsal-'));
try {
  const key = generatePrivateKey();
  const dep = privateKeyToAccount(key).address;
  const h = await C.wallets[0].sendTransaction({ to: dep, value: parseEther('10') });
  await C.pub.waitForTransactionReceipt({ hash: h });
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'contracts.json'), 'utf8'));
  for (const k of ['OysBioMining', 'OysBioValidatorStaking', 'OysBioHolderStaking']) delete reg.contracts[k];
  delete reg.mining; delete reg.staking; delete reg.holderStaking;
  const regFile = path.join(tmp, 'contracts.json');
  fs.writeFileSync(regFile, JSON.stringify(reg, null, 2));
  const before = fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'contracts.json'), 'utf8');

  // Guards: rehearsal mode refuses a non-local RPC and a missing key, before it signs anything.
  const g1 = node(['contracts/scripts/deploy-mainnet-programs.mjs', '--rehearsal', '--rpc', 'https://rpc.oys.bio', '--registry', regFile], { OYSBIO_REHEARSAL_KEY: key });
  check('rehearsal refuses a non-local RPC', g1.status !== 0 && /local --rpc/.test(g1.stderr), (g1.stderr.match(/Error: [^\n]*/) || [''])[0]);
  const g2 = node(['contracts/scripts/deploy-mainnet-programs.mjs', '--rehearsal', '--rpc', C.url, '--registry', regFile], { OYSBIO_REHEARSAL_KEY: '' });
  check('rehearsal refuses to run without its own throwaway key', g2.status !== 0 && /OYSBIO_REHEARSAL_KEY/.test(g2.stderr));
  const g3 = node(['contracts/scripts/deploy-mainnet-programs.mjs', '--rpc', C.url]);
  check('without --rehearsal the Mainnet guard asks for written approval', g3.status !== 0 && /Refusing to touch OysBio Mainnet/.test(g3.stderr));

  const run = node(['contracts/scripts/deploy-mainnet-programs.mjs', '--rehearsal', '--rpc', C.url, '--registry', regFile], { OYSBIO_REHEARSAL_KEY: key });
  process.stdout.write(run.stdout.split('\n').map((l) => (l ? '    | ' + l : l)).join('\n'));
  check('the deploy script ran to the end on the copy chain', run.status === 0, run.status === 0 ? '' : run.stderr.slice(-400));
  check('the real Mainnet registry was not touched', fs.readFileSync(path.join(ROOT, 'chain', 'mainnet', 'contracts.json'), 'utf8') === before);
  const chk = node(['contracts/scripts/check-mainnet-programs.mjs', '--rpc', C.url, '--registry', regFile, '--out', 'contracts/results/mainnet-programs-rehearsal-check.json']);
  process.stdout.write(chk.stdout.split('\n').map((l) => (l ? '    | ' + l : l)).join('\n'));
  check('independent checker: every parameter and role as planned', chk.status === 0, (chk.stdout.trim().split('\n').pop() || ''));
  const again = node(['contracts/scripts/deploy-mainnet-programs.mjs', '--rehearsal', '--rpc', C.url, '--registry', regFile], { OYSBIO_REHEARSAL_KEY: key });
  check('a second run deploys nothing twice', again.status === 0 && !/OysBio(Mining|ValidatorStaking|HolderStaking) 0x/.test(again.stdout));
} finally {
  await C.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length}`);
fs.writeFileSync(path.join(ROOT, 'contracts', 'results', 'mainnet-programs-rehearsal.json'), JSON.stringify({ date: new Date().toISOString(), passed, total: results.length, results }, null, 2) + '\n');
process.exit(passed === results.length ? 0 : 1);
