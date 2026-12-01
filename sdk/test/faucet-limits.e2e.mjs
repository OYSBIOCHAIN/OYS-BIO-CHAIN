import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http, parseEther, parseUnits, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { oysbioChain, createExplorerClient } from '../src/index.js';
import { testIp, testIpv4, fromIp } from './client-ip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const { ipKey } = createRequire(import.meta.url)(path.join(ROOT, 'explorer', 'lib', 'faucet.js'));
const RPC = process.env.OYSBIO_RPC_URL || 'http://127.0.0.1:9545';
const EXPLORER = process.env.OYSBIO_EXPLORER_URL || 'http://127.0.0.1:4000';
const chain = oysbioChain('testnet', { rpcUrl: RPC, explorerUrl: EXPLORER });
const client = createPublicClient({ chain, transport: http() });
const as = (ip) => createExplorerClient({ chain, fetch: fromIp(ip) });
const newAddr = () => privateKeyToAccount(generatePrivateKey()).address;
const results = { startedAt: new Date().toISOString(), checks: [] };
let failures = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  if (!ok) failures++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${String(detail).slice(0, 170)}]` : ''}`);
};
const outcome = (p) => p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, status: e.status, message: e.message }));
const balanceOf = (token, who) => client.readContract({ address: token, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [who] });

check('ipKey: IPv4 as is, IPv4-mapped IPv6 = the IPv4, IPv6 by /64',
  ipKey('203.0.113.7') === '203.0.113.7' && ipKey('::ffff:203.0.113.7') === '203.0.113.7'
  && ipKey('2001:db8:1:2:aaaa::1') === ipKey('2001:DB8:0001:0002:bbbb:cccc:dddd:eeee') && ipKey('2001:db8:1:2::5%eth0') === '2001:db8:1:2::/64'
  && ipKey('2001:db8:1:3::1') !== ipKey('2001:db8:1:2::1'));

const info = await as(testIp()).faucet();
check('GET /faucet: 0.1 tOYS per request, one request per IP per 24 hours', info.available && info.amount === '0.1' && info.symbol === 'tOYS' && info.limits.perIpPerDay === 1 && info.limits.perAddressHours === 24,
  JSON.stringify({ amount: info.amount, limits: info.limits }));

const ipA = testIpv4();
const a1 = newAddr();
const d1 = await outcome(as(ipA).requestFaucet(a1));
if (d1.ok) {
  await client.waitForTransactionReceipt({ hash: d1.r.txHash });
  if (d1.r.token) await client.waitForTransactionReceipt({ hash: d1.r.token.txHash });
}
const bal1 = await client.getBalance({ address: a1 });
check('IPv4 visitor: first request receives exactly 0.1 tOYS', d1.ok && bal1 === parseEther('0.1'), d1.ok ? `${d1.r.txHash} balance ${bal1}` : d1.message);
check('... and 1,000 tUSD', d1.ok && d1.r.token && (await balanceOf(d1.r.token.address, a1)) === parseUnits('1000', info.token.decimals));
const d2 = await outcome(as(ipA).requestFaucet(newAddr()));
check('same IP, another address within 24 hours: 429', !d2.ok && d2.status === 429 && /connection \(IP address\) already received/.test(d2.message), d2.message);
check('the refusal says when to try again (about 24 hours)', !d2.ok && /about 2[34] hours/.test(d2.message), d2.message);

const d3 = await outcome(as(testIpv4()).requestFaucet(a1));
check('same address from another IP within 24 hours: 429', !d3.ok && d3.status === 429 && /This address already received/.test(d3.message), d3.message);

const v6 = testIp();
const prefix = v6.split('::')[0];
const d4 = await outcome(as(v6).requestFaucet(newAddr()));
const d5 = await outcome(as(`${prefix}:ffff:1:2:3`).requestFaucet(newAddr()));
check('IPv6 visitor: first request served', d4.ok, d4.ok ? d4.r.txHash : d4.message);
check('another IPv6 address in the same /64: 429', !d5.ok && d5.status === 429, d5.message || 'was served');

const ipC = testIpv4();
const par = await Promise.all(Array.from({ length: 5 }, () => outcome(as(ipC).requestFaucet(newAddr()))));
const served = par.filter((x) => x.ok).length;
check('5 parallel requests from one IP (5 addresses): exactly 1 served, 4 refused with 429', served === 1 && par.filter((x) => !x.ok && x.status === 429).length === 4,
  par.map((x) => (x.ok ? 'ok' : x.status)).join(','));

const target = newAddr();
const par2 = await Promise.all([testIpv4(), testIpv4(), testIp()].map((ip) => outcome(as(ip).requestFaucet(target))));
for (const x of [...par, ...par2, d4]) if (x.ok) await client.waitForTransactionReceipt({ hash: x.r.txHash });
check('3 parallel requests for one address from 3 IPs: exactly 1 served', par2.filter((x) => x.ok).length === 1, par2.map((x) => (x.ok ? 'ok' : x.status)).join(','));
check('... and the address holds exactly 0.1 tOYS', (await client.getBalance({ address: target })) === parseEther('0.1'));

const main = createExplorerClient({ chain: oysbioChain('mainnet', { rpcUrl: 'http://127.0.0.1:8545', explorerUrl: EXPLORER }), fetch: fromIp(testIp()) });
const m = await outcome(main.requestFaucet(newAddr()));
check('mainnet POST /faucet: 404', !m.ok && m.status === 404, m.message);

const after = await as(testIp()).faucet();
results.faucetBalance = after.balance;
results.passed = results.checks.filter((c) => c.ok).length;
results.total = results.checks.length;
fs.writeFileSync(path.join(ROOT, 'sdk', 'results', 'faucet-limits-e2e.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.passed} of ${results.total} checks passed (faucet balance ${after.balance} tOYS)`);
process.exit(failures ? 1 : 0);
