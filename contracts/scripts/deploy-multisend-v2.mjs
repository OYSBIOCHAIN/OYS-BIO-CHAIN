// Deploys OysBioMultiSenderV2 (pausable Multi-Send) against the governance that is already on the
// network: admin = the Treasury timelock (48-hour public queue), guardian = the guardian Safe, both read
// from chain/<network>/contracts.json (on Mainnet they come from the launch genesis).
//   OYSBIO_MAINNET_DEPLOY=yes node contracts/scripts/deploy-multisend-v2.mjs --network mainnet --rpc <url> --mainnet-approval "<ref>"
import path from 'node:path';
import { keccak256, getAddress } from 'viem';
import { build } from './build.mjs';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, guardMainnet } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
guardMainnet(net, a);
const account = loadAccount(path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`)));
const w = wallet(net, account);
const chainId = await net.pub.getChainId();
if (chainId !== net.info.chainId) throw new Error(`RPC ${net.rpc} answers chain ID ${chainId}, expected ${net.info.chainId}`);
build();
const reg = readRegistry(net);
const G = reg.governance;
if (!G || !G.guardian || !Array.isArray(G.timelocks)) throw new Error('no governance (guardian, timelocks) in the registry');
const tl = G.timelocks.find((t) => t.allocation === 'treasury') || G.timelocks[0];
const admin = getAddress(tl.address);
const guardian = getAddress(G.guardian.address);
for (const [n, x] of [['admin timelock', admin], ['guardian Safe', guardian]]) {
  const code = await net.pub.getCode({ address: x });
  if (!code || code === '0x') throw new Error(`${n} ${x} has no code on ${net.info.name}`);
}
if (reg.contracts.OysBioMultiSenderV2 && !a.has('redeploy')) {
  console.log(`OysBioMultiSenderV2 already at ${reg.contracts.OysBioMultiSenderV2.address}`);
  process.exit(0);
}
const art = artifact('OysBioMultiSenderV2');
const hash = await w.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [admin, guardian] });
const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 120000 });
if (r.status !== 'success') throw new Error(`deployment reverted (${hash})`);
const code = await net.pub.getCode({ address: r.contractAddress });
const read = (fn) => net.pub.readContract({ address: r.contractAddress, abi: art.abi, functionName: fn });
const [gotAdmin, gotGuardian] = await Promise.all([read('admin'), read('guardian')]);
if (getAddress(gotAdmin) !== admin || getAddress(gotGuardian) !== guardian) throw new Error('admin or guardian not set as expected');
reg.contracts.OysBioMultiSenderV2 = {
  address: r.contractAddress.toLowerCase(), version: '2.0.0', deployTx: hash, block: Number(r.blockNumber), deployer: account.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: art.compiler.version, evmVersion: art.compiler.settings.evmVersion,
  source: 'contracts/src/OysBioMultiSenderV2.sol', runtimeCodeKeccak: keccak256(code), admin: admin.toLowerCase(), guardian: guardian.toLowerCase(),
  verified: false, review: 'Internal review only. Independent security review still outstanding (audit OYS-62).',
  approval: net.info.testnet ? undefined : String(a.get('mainnet-approval')),
};
G.pausable = [...(G.pausable || []).filter((p) => p.name !== 'Multi-Send V2'), { address: r.contractAddress.toLowerCase(), name: 'Multi-Send V2', admin: admin.toLowerCase(), guardian: guardian.toLowerCase(), block: Number(r.blockNumber) }];
writeRegistry(net, reg);
console.log(`OysBioMultiSenderV2 ${r.contractAddress} (block ${r.blockNumber}, gas ${r.gasUsed}); admin ${admin} (${tl.label}), guardian ${guardian}`);
