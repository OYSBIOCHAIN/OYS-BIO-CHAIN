// TESTNET ONLY: deploys the test stand-ins for well-known coins (tUSDC, tUSDT, tETH, tBNB, tSOL, tBTC) as
// OysBioTestAsset contracts, each with its picture (contracts/test-assets/logos.json, made by
// test-asset-logos.mjs) in contractURI, and records them in chain/testnet/contracts.json (testTokens) with the
// amount the faucet hands out. They are not the real coins, are not backed by anything and have no value; the
// contract itself refuses to deploy on OysBio mainnet.
//   node contracts/scripts/deploy-test-assets.mjs [--rpc https://testnet-rpc.oys.bio] [--only tETH]
import fs from 'node:fs';
import path from 'node:path';
import { keccak256 } from 'viem';
import { args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, ROOT, MAINNET_CHAIN_ID } from './net.mjs';

export const TEST_ASSETS = [
  { key: 'TUSDC', symbol: 'tUSDC', name: 'OysBio Test USDC', real: 'USD Coin (USDC)', decimals: 6, faucet: '1000', maxMint: '100000' },
  { key: 'TUSDT', symbol: 'tUSDT', name: 'OysBio Test USDT', real: 'Tether USD (USDT)', decimals: 6, faucet: '1000', maxMint: '100000' },
  { key: 'TETH', symbol: 'tETH', name: 'OysBio Test ETH', real: 'Ether (ETH)', decimals: 18, faucet: '1', maxMint: '100' },
  { key: 'TBNB', symbol: 'tBNB', name: 'OysBio Test BNB', real: 'BNB', decimals: 18, faucet: '2', maxMint: '500' },
  { key: 'TSOL', symbol: 'tSOL', name: 'OysBio Test SOL', real: 'Solana (SOL)', decimals: 9, faucet: '10', maxMint: '5000' },
  { key: 'TBTC', symbol: 'tBTC', name: 'OysBio Test BTC', real: 'Bitcoin (BTC)', decimals: 8, faucet: '0.05', maxMint: '5' },
];

const units = (v, d) => {
  const [i, f = ''] = String(v).split('.');
  return BigInt(i) * 10n ** BigInt(d) + BigInt((f + '0'.repeat(d)).slice(0, d) || '0');
};
const dataJson = (obj) => 'data:application/json;charset=utf-8,' + JSON.stringify(obj).replace(/%/g, '%25').replace(/#/g, '%23');

const a = args();
const net = network('testnet', a.get('rpc', 'https://testnet-rpc.oys.bio'));
if (!net.info.testnet || net.info.chainId === MAINNET_CHAIN_ID) throw new Error('Testnet only.');
const chainId = await net.pub.getChainId();
if (chainId !== net.info.chainId || chainId === MAINNET_CHAIN_ID) throw new Error(`RPC is on chain ${chainId}, not the OysBio testnet.`);
const logos = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'test-assets', 'logos.json'), 'utf8'));
const art = artifact('OysBioTestAsset');
const acc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer'));
const w = wallet(net, acc);
const only = a.get('only');
const reg = readRegistry(net);
reg.testTokens = reg.testTokens || {};

for (const t of TEST_ASSETS) {
  if (only && only !== t.symbol) continue;
  if (reg.testTokens[t.key] && !a.has('again')) {
    console.log(`${t.symbol}: already at ${reg.testTokens[t.key].address}`);
    continue;
  }
  if (!logos[t.symbol]) throw new Error(`No picture for ${t.symbol}: run test-asset-logos.mjs first.`);
  const about = {
    name: t.name,
    symbol: t.symbol,
    description: `A test stand-in for ${t.real} on the OysBio testnet, for trying the apps. It is not ${t.real}, is not backed by anything and has no value. Free from the testnet faucet.`,
    image: logos[t.symbol],
  };
  const uri = dataJson(about);
  const hash = await w.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [t.name, t.symbol, t.decimals, units(t.maxMint, t.decimals), uri] });
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (r.status !== 'success') throw new Error(`${t.symbol}: deployment ${hash} reverted`);
  const address = r.contractAddress.toLowerCase();
  const code = await net.pub.getCode({ address });
  reg.testTokens[t.key] = {
    address, name: t.name, symbol: t.symbol, decimals: t.decimals,
    faucet: t.faucet, maxMint: t.maxMint,
    deployTx: hash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed),
    deployer: acc.address, deployedAt: new Date().toISOString(),
    note: `Test stand-in for ${t.real}, testnet only. Not the real coin, not backed, no value. Free from the faucet; anyone may mint up to ${t.maxMint} per call.`,
    contract: 'OysBioTestAsset', compiler: art.compiler.version,
    source: `contracts/${art.sourceName}:OysBioTestAsset`, sourceSha256: art.sourceSha256,
    runtimeCodeKeccak: keccak256(code),
    verified: false,
  };
  writeRegistry(net, reg);
  console.log(`${t.symbol} ${address} (block ${r.blockNumber}, gas ${r.gasUsed})`);
}
