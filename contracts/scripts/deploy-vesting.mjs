import { createWalletClient, http, getAddress, parseEther, formatEther, keccak256 } from 'viem';
import path from 'node:path';
import { ROOT, args, network, loadAccount, readRegistry, writeRegistry, artifact } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
if (!net.info.testnet) throw new Error('Only for the testnet: mainnet vesting is written into the launch genesis (docs/genesis-resmi.md).');
const reg = readRegistry(net);
const beneficiary = getAddress(a.get('beneficiary', '0x20CDA1ccb1831f2639D84ab30cAcD195c3553909'));
const amount = parseEther(String(a.get('amount', '30')));
const n = Number(a.get('releases', 3));
const every = Number(a.get('every-hours', 24)) * 3600;
const account = loadAccount(path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`)));
const wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });
const V = artifact('OysBioVesting');

const now = Number((await net.pub.getBlock()).timestamp);
const times = Array.from({ length: n }, (_, i) => BigInt(now + (i + 1) * every));
console.log(`deploying OysBioVesting on ${net.info.name}: ${formatEther(amount)} ${net.info.symbol} to ${beneficiary}, ${n} releases every ${every / 3600} h`);
const hash = await wallet.deployContract({ abi: V.abi, bytecode: V.bytecode, args: [beneficiary, times], value: amount });
const r = await net.pub.waitForTransactionReceipt({ hash });
if (r.status !== 'success') throw new Error('deployment reverted');
const code = await net.pub.getCode({ address: r.contractAddress });
reg.contracts.OysBioVestingDemo = {
  address: r.contractAddress.toLowerCase(), version: '1.0.0', deployTx: hash, block: Number(r.blockNumber), deployer: account.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: V.compiler.version, optimizer: V.compiler.settings.optimizer,
  evmVersion: V.compiler.settings.evmVersion, source: 'contracts/src/OysBioVesting.sol', sourceSha256: V.sourceSha256,
  runtimeCodeKeccak: keccak256(code), beneficiary: beneficiary.toLowerCase(), amount: formatEther(amount),
  releases: times.map((t) => new Date(Number(t) * 1000).toISOString()),
  review: 'Testnet demo. Internal review (audit report revision 6.9); independent audit required before TGE.',
};
writeRegistry(net, reg);
console.log(`OysBioVestingDemo ${r.contractAddress} (block ${r.blockNumber}); releases ${reg.contracts.OysBioVestingDemo.releases.join(', ')}`);
console.log('Next: node scripts/verify.mjs --network testnet');
