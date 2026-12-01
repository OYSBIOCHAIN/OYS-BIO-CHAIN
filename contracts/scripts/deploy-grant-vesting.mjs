// Deploys an OysBioGrantVesting: OYS for one beneficiary in equal monthly parts after Network Launch, revocable once by
// the grantor (what is due stays with the beneficiary, the rest goes back to the grantor). The deployer only pays gas;
// the grantor funds the contract afterwards by sending OYS to its address from their own wallet.
//
//   node scripts/deploy-grant-vesting.mjs --network testnet --grantor 0x... --beneficiary 0x... [--first 1 --last 12]
//        [--launch 2027-07-01T00:00:00Z] [--name OysBioGrantVesting-<label>] [--dry-run]
//   Mainnet also needs: --mainnet-approval "<reference>" and OYSBIO_MAINNET_DEPLOY=yes (see net.mjs guardMainnet).
//
// The dates default to Network Launch from chain/<network>/launch.json (the same date the genesis vesting uses), plus
// whole calendar months: --first 1 --last 12 = the 1st of each month from August 2027 to July 2028.
import fs from 'node:fs';
import path from 'node:path';
import { createWalletClient, http, getAddress, isAddress, keccak256, formatEther } from 'viem';
import { ROOT, args, network, loadAccount, readRegistry, writeRegistry, artifact, guardMainnet } from './net.mjs';

function addMonthsUTC(date, months) {
  const d = new Date(date);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
}

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
const need = (k) => {
  const v = a.get(k);
  if (!v || v === true || !isAddress(String(v))) throw new Error(`--${k} <address> is required`);
  return getAddress(String(v));
};
const grantor = need('grantor');
const beneficiary = need('beneficiary');
if (grantor === beneficiary) throw new Error('the grantor and the beneficiary must differ');
const first = Number(a.get('first', 1));
const last = Number(a.get('last', 12));
if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last - first + 1 > 120) throw new Error('--first/--last: whole months, at most 120 dates');
const launchFile = path.join(ROOT, 'chain', net.name, 'launch.json');
const launchArg = a.get('launch');
const launch = launchArg && launchArg !== true ? String(launchArg) : fs.existsSync(launchFile) ? JSON.parse(fs.readFileSync(launchFile, 'utf8')).launchDate : null;
if (!launch || Number.isNaN(Date.parse(launch))) throw new Error('--launch <ISO date> is required (no launch.json for this network)');
const dates = [];
for (let m = first; m <= last; m++) dates.push(addMonthsUTC(launch, m));
const times = dates.map((d) => BigInt(Math.floor(d.getTime() / 1000)));
const name = String(a.get('name', 'OysBioGrantVesting'));
if (!name.startsWith('OysBioGrantVesting')) throw new Error('--name must start with OysBioGrantVesting (the verify script looks for that)');

console.log(`${net.info.name}: OysBioGrantVesting "${name}"`);
console.log(`  grantor     ${grantor} (may revoke once; funds it afterwards)`);
console.log(`  beneficiary ${beneficiary}`);
console.log(`  ${times.length} equal parts, Network Launch ${launch} + months ${first}..${last}:`);
for (const d of dates) console.log(`    ${d.toISOString()}`);
if (a.has('dry-run')) process.exit(0);

guardMainnet(net, a);
const reg = readRegistry(net);
if (reg.contracts[name]) throw new Error(`${name} is already in chain/${net.name}/contracts.json; pick another --name`);
const account = loadAccount(path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`)));
const wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });
const V = artifact('OysBioGrantVesting');
const hash = await wallet.deployContract({ abi: V.abi, bytecode: V.bytecode, args: [grantor, beneficiary, times] });
const r = await net.pub.waitForTransactionReceipt({ hash });
if (r.status !== 'success') throw new Error('deployment reverted');
const address = r.contractAddress;
const read = (functionName) => net.pub.readContract({ address, abi: V.abi, functionName });
const checks = {
  grantor: getAddress(await read('grantor')) === grantor,
  beneficiary: getAddress(await read('beneficiary')) === beneficiary,
  dates: JSON.stringify((await read('releaseTimes')).map(String)) === JSON.stringify(times.map(String)),
  notRevoked: (await read('revoked')) === false,
};
for (const [k, ok] of Object.entries(checks)) if (!ok) throw new Error(`check failed after deployment: ${k}`);
const code = await net.pub.getCode({ address });
reg.contracts[name] = {
  address: address.toLowerCase(), version: '1.0.0', deployTx: hash, block: Number(r.blockNumber), deployer: account.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: V.compiler.version, optimizer: V.compiler.settings.optimizer,
  evmVersion: V.compiler.settings.evmVersion, source: 'contracts/src/OysBioGrantVesting.sol', sourceSha256: V.sourceSha256,
  runtimeCodeKeccak: keccak256(code), grantor: grantor.toLowerCase(), beneficiary: beneficiary.toLowerCase(),
  releases: dates.map((d) => d.toISOString()), funded: false, verified: false,
  ...(a.get('mainnet-approval') && a.get('mainnet-approval') !== true ? { approval: String(a.get('mainnet-approval')) } : {}),
};
writeRegistry(net, reg);
console.log(`${name} ${address} (block ${r.blockNumber}, gas ${r.gasUsed}); deployer left ${formatEther(await net.pub.getBalance({ address: account.address }))} ${net.info.symbol}`);
console.log(`Next: node scripts/verify.mjs --network ${net.name} ...; then the grantor sends the OYS to ${address}.`);
