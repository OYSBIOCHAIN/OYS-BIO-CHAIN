// The OysBio NFT market (OysBio DeFi, app.oys.bio/market): fixed-price ERC-721 sales for the native coin, fee 2%,
// creator royalties (ERC-2981) honoured up to 10%; a sale completes only when the buyer really owns the NFT.
//   testnet: admin = the testnet timelock, fee to the testnet Treasury allocation.
//   mainnet: admin and fee = the Treasury timelock (48 hours).
// Writes chain/<net>/contracts.json (contracts.OysBioNFTMarket and section "market").
//   node contracts/scripts/deploy-market.mjs --network testnet --rpc http://127.0.0.1:19545 [--fee-bps 200] [--again]
//   OYSBIO_MAINNET_DEPLOY=yes node contracts/scripts/deploy-market.mjs --network mainnet --rpc <rpc> --mainnet-approval "<ref>"
import path from 'node:path';
import { getAddress, keccak256 } from 'viem';
import { build } from './build.mjs';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact, guardMainnet } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
guardMainnet(net, a);
const MAINNET = !net.info.testnet;
if ((await net.pub.getChainId()) !== net.info.chainId) throw new Error('wrong chain');
build();
const reg = readRegistry(net);
if (reg.market && !a.has('again')) { console.log(`already deployed at ${reg.market.address} (--again for a new one)`); process.exit(0); }
const treasuryTimelock = ((reg.governance && reg.governance.timelocks) || []).find((t) => t.allocation === 'treasury');
const admin = getAddress(a.get('admin', MAINNET ? treasuryTimelock.address : reg.contracts.OysBioTimelock.address));
const treasury = getAddress(a.get('fee-recipient', MAINNET ? treasuryTimelock.address : (net.info.allocations || []).find((x) => x.key === 'treasury').address));
const feeBps = Number(a.get('fee-bps', 200));
const deployerAcc = loadAccount(path.join(ROOT, 'keys', net.name, 'deployer'));
const deployer = wallet(net, deployerAcc);
const M = artifact('OysBioNFTMarket');
const r = await net.pub.waitForTransactionReceipt({ hash: await deployer.deployContract({ abi: M.abi, bytecode: M.bytecode, args: [admin, treasury, feeBps], gas: 3_000_000n }), timeout: 180000 });
if (r.status !== 'success') throw new Error('deploy reverted');
const addr = r.contractAddress;
const rd = (fn) => net.pub.readContract({ address: addr, abi: M.abi, functionName: fn });
const checks = {
  [`admin is the timelock ${admin}`]: getAddress(await rd('admin')) === admin,
  [`fee ${feeBps / 100}% to ${treasury}`]: getAddress(await rd('feeRecipient')) === treasury && Number(await rd('feeBps')) === feeBps,
  'not paused, no pending admin': (await rd('paused')) === false && /^0x0{40}$/.test(await rd('pendingAdmin')),
  'runtime code = the build': keccak256(await net.pub.getCode({ address: addr })) === keccak256(M.deployedBytecode),
};
for (const [k, v] of Object.entries(checks)) console.log(`${v ? 'OK  ' : 'FAIL'} ${k}`);
if (Object.values(checks).some((v) => !v)) throw new Error('deploy checks failed');
if (reg.market) reg.marketPrevious = [...(reg.marketPrevious || []), { address: reg.market.address, replacedAt: new Date().toISOString() }];
reg.contracts.OysBioNFTMarket = { address: addr.toLowerCase(), version: '1.2.0', deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address, deployedAt: new Date().toISOString(), runtimeCodeKeccak: keccak256(await net.pub.getCode({ address: addr })), source: 'contracts/src/OysBioNFTMarket.sol', verified: false };
reg.market = {
  address: addr.toLowerCase(), deployBlock: Number(r.blockNumber), admin: admin.toLowerCase(), feeRecipient: treasury.toLowerCase(), feeBps, maxFeeBps: 500, maxRoyaltyBps: 1000,
  note: `${MAINNET ? 'Mainnet. Admin and fee address: the Treasury timelock (48 hours).' : 'Testnet.'} Fixed-price ERC-721 sales for the native coin; the NFT stays with the seller until sold and must reach the buyer for the sale to complete. Fee ${feeBps / 100}%, creator royalty (ERC-2981) honoured up to 10%.`,
};
writeRegistry(net, reg);
console.log(`OysBioNFTMarket ${addr} (block ${r.blockNumber})`);
