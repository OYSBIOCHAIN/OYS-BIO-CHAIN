import path from 'node:path';
import { keccak256, parseUnits } from 'viem';
import { build } from './build.mjs';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, guardMainnet } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
guardMainnet(net, a);
const keyDir = path.resolve(ROOT, a.get('key-dir', `keys/${net.name}/deployer`));
const account = loadAccount(keyDir);
const w = wallet(net, account);
const chainId = await net.pub.getChainId();
if (chainId !== net.info.chainId) throw new Error(`RPC ${net.rpc} answers chain ID ${chainId}, expected ${net.info.chainId}`);

build();
const reg = readRegistry(net);
const balance = await net.pub.getBalance({ address: account.address });
console.log(`${net.info.name} (chain ${chainId}) via ${net.rpc}`);
console.log(`deployer ${account.address}, balance ${Number(balance / 10n ** 15n) / 1000} ${net.info.symbol}`);

async function deploy(name, ctorArgs = []) {
  const art = artifact(name);
  const hash = await w.deployContract({ abi: art.abi, bytecode: art.bytecode, args: ctorArgs });
  console.log(`  ${name}: tx ${hash}`);
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 120000 });
  if (r.status !== 'success') throw new Error(`${name} deployment reverted (${hash})`);
  const code = await net.pub.getCode({ address: r.contractAddress });
  if (!code || code === '0x') throw new Error(`${name}: no code at ${r.contractAddress}`);
  console.log(`  ${name}: ${r.contractAddress} (block ${r.blockNumber}, gas ${r.gasUsed})`);
  return { art, r, code };
}

const existing = reg.contracts.OysBioMultiSender;
if (existing && !a.has('redeploy')) {
  console.log(`OysBioMultiSender already deployed at ${existing.address} (use --redeploy for a new one)`);
} else {
  const { art, r, code } = await deploy('OysBioMultiSender');
  const version = await net.pub.readContract({ address: r.contractAddress, abi: art.abi, functionName: 'VERSION' });
  reg.contracts.OysBioMultiSender = {
    address: r.contractAddress,
    version,
    deployTx: r.transactionHash,
    block: Number(r.blockNumber),
    deployer: account.address,
    deployedAt: new Date().toISOString(),
    gasUsed: Number(r.gasUsed),
    compiler: art.compiler.version,
    optimizer: art.compiler.settings.optimizer,
    evmVersion: art.compiler.settings.evmVersion,
    source: 'contracts/src/OysBioMultiSender.sol',
    sourceSha256: art.sourceSha256,
    runtimeCodeKeccak: keccak256(code),
    verified: false,
    review: net.info.testnet ? 'Internal review (audit report revision 6.2). Independent security review required before Mainnet.' : 'Internal review only (audit report revision 6.2). Independent security review still outstanding.',
    approval: net.info.testnet ? undefined : String(a.get('mainnet-approval')),
    previous: existing ? [...(existing.previous || []), { address: existing.address, replacedAt: new Date().toISOString() }] : undefined,
  };
  writeRegistry(net, reg);
}

if (a.has('test-token')) {
  if (!net.info.testnet) throw new Error('Test tokens are for testnets only.');
  if (reg.testTokens && reg.testTokens.TUSD && !a.has('redeploy')) {
    console.log(`Test token already at ${reg.testTokens.TUSD.address}`);
  } else {
    const { art, r } = await deploy('MockERC20', ['OysBio Test USD', 'tUSD', 6]);
    const mint = await w.writeContract({ address: r.contractAddress, abi: art.abi, functionName: 'mint', args: [account.address, parseUnits('100000000', 6)] });
    await net.pub.waitForTransactionReceipt({ hash: mint });
    reg.testTokens = {
      ...(reg.testTokens || {}),
      TUSD: {
        address: r.contractAddress, name: 'OysBio Test USD', symbol: 'tUSD', decimals: 6, deployTx: r.transactionHash, block: Number(r.blockNumber),
        note: 'Test token with a public mint, for Multi-Send tests on the testnet only. Has no value.',
        compiler: art.compiler.version, source: 'contracts/test/mocks/Mocks.sol:MockERC20',
      },
    };
    writeRegistry(net, reg);
  }
}
console.log(`registry: chain/${net.name}/contracts.json`);
