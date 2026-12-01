// Testnet only: deploys "ItemsWithUri", a test NFT collection whose metadata lives outside the chain
// (https://oys.bio/test-nft/<id>.json), mints items 1 to 4 to the deployer and records it in
// chain/testnet/contracts.json (testNfts). Used to check NFT pictures in the explorer and the wallet:
//   item 1: SVG picture on oys.bio, item 2: PNG on the explorer, item 3: picture on a private address
//   (must be refused), item 4: a 17 MB file that is not a picture (must be refused).
//   node contracts/scripts/deploy-test-nft.mjs [--rpc https://testnet-rpc.oys.bio]
import path from 'node:path';
import { args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, ROOT } from './net.mjs';

const a = args();
const net = network('testnet', a.get('rpc', 'https://testnet-rpc.oys.bio'));
if (!net.info.testnet) throw new Error('Testnet only.');
const reg = readRegistry(net);
reg.testNfts = reg.testNfts || {};
if (reg.testNfts.ItemsWithUri && !a.has('again')) {
  console.log(`already deployed: ${reg.testNfts.ItemsWithUri.address}`);
  process.exit(0);
}
const acc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer'));
const w = wallet(net, acc);
const art = artifact('ItemsWithUri');
const base = String(a.get('base', 'https://oys.bio/test-nft/'));
const wait = async (hash) => {
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 120000 });
  if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
  return r;
};
const r = await wait(await w.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [base] }));
const address = r.contractAddress.toLowerCase();
for (let i = 0; i < 4; i++) await wait(await w.writeContract({ address, abi: art.abi, functionName: 'mint', args: [acc.address] }));
reg.testNfts.ItemsWithUri = {
  address, deployTx: r.transactionHash, block: Number(r.blockNumber), owner: acc.address, metadataBase: base, items: 4,
  note: 'Test NFTs with metadata outside the chain: 1 SVG on oys.bio, 2 PNG on the explorer, 3 private address (refused), 4 oversized non-picture (refused).',
};
writeRegistry(net, reg);
console.log(`ItemsWithUri ${address}, items 1-4 minted to ${acc.address}`);
