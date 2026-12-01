import fs from 'node:fs';
import path from 'node:path';
import { keccak256 } from 'viem';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, guardMainnet } from './net.mjs';

const V = path.join(ROOT, 'contracts', 'vendor', 'safe-1.4.1');
const PROV = JSON.parse(fs.readFileSync(path.join(V, 'PROVENANCE.json'), 'utf8'));
const NAMES = ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler', 'MultiSendCallOnly'];

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
guardMainnet(net, a);
const account = loadAccount(path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`)));
const w = wallet(net, account);
const chainId = await net.pub.getChainId();
if (chainId !== net.info.chainId) throw new Error(`RPC ${net.rpc} answers chain ID ${chainId}, expected ${net.info.chainId}`);
const reg = readRegistry(net);
console.log(`${net.info.name} (chain ${chainId}) via ${net.rpc}`);
console.log(`deployer ${account.address}, balance ${Number((await net.pub.getBalance({ address: account.address })) / 10n ** 15n) / 1000} ${net.info.symbol}`);

for (const name of NAMES) {
  const existing = reg.contracts[name];
  if (existing && !a.has('redeploy')) {
    console.log(`${name} already at ${existing.address}`);
    continue;
  }
  const art = JSON.parse(fs.readFileSync(path.join(V, `${name}.json`), 'utf8'));
  const hash = await w.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [] });
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 120000 });
  if (r.status !== 'success') throw new Error(`${name} deployment reverted (${hash})`);
  const code = await net.pub.getCode({ address: r.contractAddress });
  const codeHash = keccak256(code);
  const canonical = PROV.contracts[name].runtimeCodeHash;
  if (codeHash !== canonical) throw new Error(`${name}: runtime code ${codeHash} differs from Safe canonical ${canonical}`);
  console.log(`  ${name}: ${r.contractAddress} (block ${r.blockNumber}, gas ${r.gasUsed}), code = Safe canonical`);
  reg.contracts[name] = {
    address: r.contractAddress,
    version: '1.4.1',
    deployTx: r.transactionHash,
    block: Number(r.blockNumber),
    deployer: account.address,
    deployedAt: new Date().toISOString(),
    gasUsed: Number(r.gasUsed),
    compiler: PROV.compiler.version,
    optimizer: PROV.compiler.settings.optimizer,
    source: `${PROV.package} (${art.sourceName}), vendored in contracts/vendor/safe-1.4.1`,
    runtimeCodeKeccak: codeHash,
    codeMatchesCanonical: true,
    canonicalEthereum: PROV.contracts[name].canonicalEthereum,
    verified: false,
    review: 'Safe 1.4.1 contracts as published and audited by Safe (unmodified; runtime code equals the canonical Ethereum deployment).',
    approval: net.info.testnet ? undefined : String(a.get('mainnet-approval')),
    previous: existing ? [...(existing.previous || []), { address: existing.address, replacedAt: new Date().toISOString() }] : undefined,
  };
  writeRegistry(net, reg);
}
console.log(`registry: chain/${net.name}/contracts.json`);
