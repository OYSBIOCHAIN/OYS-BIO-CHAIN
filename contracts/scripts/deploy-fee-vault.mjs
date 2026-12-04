// Deploys OysBioFeeVault, the contract that receives the gas fees of the network from the fee vault block on (node
// rule ChainConfig.OysBioFeeVaultBlock / OysBioFeeVault, scheduled in a node release: params/oysbio.go). The owner is
// the only account that can withdraw; it is given explicitly, never taken from the deployer by default.
//   node contracts/scripts/deploy-fee-vault.mjs --network testnet --owner <address>
//   OYSBIO_MAINNET_DEPLOY=yes node contracts/scripts/deploy-fee-vault.mjs --network mainnet --rpc <url> --owner <address> --mainnet-approval "<ref>"
// The vault address this prints goes into the node release schedule; deploying again gives another address, so an
// existing entry is kept unless --redeploy is given (and only before any release carries the old address).
import path from 'node:path';
import { keccak256, getAddress, isAddress, zeroAddress } from 'viem';
import { build } from './build.mjs';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, guardMainnet } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
guardMainnet(net, a);
const ownerArg = a.get('owner');
if (typeof ownerArg !== 'string' || !isAddress(ownerArg) || getAddress(ownerArg) === zeroAddress) throw new Error('--owner <address> is required (the only account that can withdraw)');
const owner = getAddress(ownerArg);
const account = loadAccount(path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`)));
const w = wallet(net, account);
const chainId = await net.pub.getChainId();
if (chainId !== net.info.chainId) throw new Error(`RPC ${net.rpc} answers chain ID ${chainId}, expected ${net.info.chainId}`);
build();
const reg = readRegistry(net);
if (reg.contracts.OysBioFeeVault && !a.has('redeploy')) {
  console.log(`OysBioFeeVault already at ${reg.contracts.OysBioFeeVault.address} (owner ${reg.contracts.OysBioFeeVault.owner})`);
  process.exit(0);
}
const art = artifact('OysBioFeeVault');
const hash = await w.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [owner] });
const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 120000 });
if (r.status !== 'success') throw new Error(`deployment reverted (${hash})`);
const code = await net.pub.getCode({ address: r.contractAddress });
const read = (fn) => net.pub.readContract({ address: r.contractAddress, abi: art.abi, functionName: fn });
const [gotOwner, pending, version] = await Promise.all([read('owner'), read('pendingOwner'), read('VERSION')]);
if (getAddress(gotOwner) !== owner || pending !== zeroAddress || version !== '1.0.0') throw new Error(`unexpected state: owner ${gotOwner}, pending ${pending}, version ${version}`);
reg.contracts.OysBioFeeVault = {
  address: r.contractAddress.toLowerCase(), version, deployTx: hash, block: Number(r.blockNumber), deployer: account.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: art.compiler.version, evmVersion: art.compiler.settings.evmVersion,
  source: 'contracts/src/OysBioFeeVault.sol', runtimeCodeKeccak: keccak256(code), owner: owner.toLowerCase(),
  feeVaultBlock: null, verified: false,
  review: 'Internal review only (Foundry 13 tests, 15/15 mutants killed, lab fork test). Independent security review outstanding.',
  approval: net.info.testnet ? undefined : String(a.get('mainnet-approval')),
};
writeRegistry(net, reg);
console.log(`OysBioFeeVault ${r.contractAddress} (block ${r.blockNumber}, gas ${r.gasUsed}); owner ${owner}`);
console.log('Next: put this address and a fee vault block into OysBioFeeVaultSchedule (params/oysbio.go) of the node release.');
