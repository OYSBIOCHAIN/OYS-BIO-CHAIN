import fs from 'node:fs';
import path from 'node:path';
import { getAddress, parseEther, formatEther, keccak256, parseEventLogs, zeroAddress } from 'viem';
import { ROOT, args, network, loadAccount, wallet, readRegistry, writeRegistry, artifact } from './net.mjs';
import { FACTORY_ABI, SAFE_ABI, createSafeCall, safeTxTypedData, safeTxHash, normalizeTx, packSignatures, execCall } from '../../explorer/web/src/lib/multisig-core.js';
import { GOVERNANCE_DELAY_SECONDS, actions, scheduleTx, cancelTx, saltOf } from '../../explorer/web/src/lib/governance-core.js';

const a = args();
const net = network('testnet', a.get('rpc'));
if (!net.info.testnet) throw new Error('Testnet only: mainnet governance is written into the launch genesis (docs/genesis-resmi.md).');
const EXPLORER = String(a.get('explorer', 'http://127.0.0.1:4000')).replace(/\/$/, '');
const API = `${EXPLORER}/testnet/api`;
const DEMO = path.join(ROOT, 'keys', 'testnet', 'multisig-demo');
const reg = readRegistry(net);
const C = reg.contracts;
for (const k of ['SafeL2', 'SafeProxyFactory', 'CompatibilityFallbackHandler']) if (!C[k]) throw new Error(`${k} is not deployed on the testnet (scripts/deploy-safe.mjs)`);
const demo = JSON.parse(fs.readFileSync(path.join(DEMO, 'safe.json'), 'utf8'));
const owners = [1, 2, 3].map((i) => loadAccount(path.join(DEMO, `owner${i}`)));
const govSafe = getAddress(demo.safe);
const deployerAcc = loadAccount(path.join(ROOT, 'keys', 'testnet', 'deployer'));
const deployer = wallet(net, deployerAcc);
const wait = async (hash) => {
  const r = await net.pub.waitForTransactionReceipt({ hash, timeout: 120000 });
  if (r.status !== 'success') throw new Error(`transaction ${hash} reverted`);
  return r;
};
const base = (art, r, extra) => ({
  address: r.contractAddress.toLowerCase(), deployTx: r.transactionHash, block: Number(r.blockNumber), deployer: deployerAcc.address,
  deployedAt: new Date().toISOString(), gasUsed: Number(r.gasUsed), compiler: art.compiler.version, optimizer: art.compiler.settings.optimizer,
  evmVersion: art.compiler.settings.evmVersion, sourceSha256: art.sourceSha256, ...extra,
});
reg.governance = reg.governance || {};
const G = reg.governance;

if (!G.guardian) {
  const gOwners = [owners[1].address, owners[2].address];
  const c = createSafeCall({ factory: C.SafeProxyFactory.address, singleton: C.SafeL2.address, fallbackHandler: C.CompatibilityFallbackHandler.address, owners: gOwners, threshold: 1, saltNonce: BigInt(keccak256(new TextEncoder().encode('oysbio-testnet-guardian'))) });
  const r = await wait(await deployer.sendTransaction({ to: c.to, data: c.data }));
  const safe = getAddress(parseEventLogs({ abi: FACTORY_ABI, logs: r.logs, eventName: 'ProxyCreation' })[0].args.proxy);
  G.guardian = { address: safe.toLowerCase(), owners: gOwners, threshold: 1, createdTx: r.transactionHash, block: Number(r.blockNumber), can: ['cancel queued operations', 'pause pausable contracts'], note: 'Testnet demo: 1 signature for fast response. Mainnet: set in the launch plan (governance.guardian), at least 2 owners.' };
  writeRegistry(net, reg);
  console.log(`guardian Safe ${safe} (owners 2 and 3, 1 signature)`);
} else console.log(`guardian Safe ${G.guardian.address}`);
const guardian = getAddress(G.guardian.address);

const TL = artifact('OysBioTimelock');
if (!C.OysBioTimelock) {
  const hash = await deployer.deployContract({ abi: TL.abi, bytecode: TL.bytecode, args: [BigInt(GOVERNANCE_DELAY_SECONDS), [govSafe], [guardian], [zeroAddress], zeroAddress] });
  const r = await wait(hash);
  const code = await net.pub.getCode({ address: r.contractAddress });
  C.OysBioTimelock = base(TL, r, {
    version: '1.0.0', source: 'contracts/src/OysBioTimelock.sol (OpenZeppelin TimelockController 5.4.0)', runtimeCodeKeccak: keccak256(code),
    delaySeconds: GOVERNANCE_DELAY_SECONDS, proposer: govSafe.toLowerCase(), cancellers: [govSafe.toLowerCase(), guardian.toLowerCase()], executors: 'anyone', admin: 'none (self-administered)',
    review: 'Testnet demo treasury. OpenZeppelin TimelockController 5.4.0 unchanged; internal review (audit report revision 7.1).',
  });
  writeRegistry(net, reg);
  console.log(`OysBioTimelock ${r.contractAddress} (48 h, proposer ${govSafe}, guardian ${guardian})`);
}
const timelock = getAddress(C.OysBioTimelock.address);
const fund = parseEther(String(a.get('fund', '200')));
const have = await net.pub.getBalance({ address: timelock });
if (have < fund) {
  await wait(await deployer.sendTransaction({ to: timelock, value: fund - have }));
  console.log(`timelock funded: ${formatEther(fund)} ${net.info.symbol}`);
}

const MS2 = artifact('OysBioMultiSenderV2');
if (!C.OysBioMultiSenderV2) {
  const r = await wait(await deployer.deployContract({ abi: MS2.abi, bytecode: MS2.bytecode, args: [timelock, guardian] }));
  const code = await net.pub.getCode({ address: r.contractAddress });
  C.OysBioMultiSenderV2 = base(MS2, r, {
    version: '2.0.0', source: 'contracts/src/OysBioMultiSenderV2.sol', runtimeCodeKeccak: keccak256(code), admin: timelock.toLowerCase(), guardian: guardian.toLowerCase(),
    review: 'Version 1 plus emergency pause (internal review, audit report revision 7.1). Independent security review required before Mainnet.',
  });
  writeRegistry(net, reg);
  console.log(`OysBioMultiSenderV2 ${r.contractAddress} (admin = timelock, guardian = guardian Safe)`);
}

G.model = 'Company multisig + 48-hour timelock (audit revision 7.1)';
G.delaySeconds = GOVERNANCE_DELAY_SECONDS;
G.governanceSafe = { address: govSafe.toLowerCase(), owners: demo.owners, threshold: demo.threshold, note: 'Testnet demo governance Safe (keys/testnet/multisig-demo).' };
G.timelocks = [{ address: timelock.toLowerCase(), label: 'Treasury timelock (testnet demo)', proposer: govSafe.toLowerCase(), cancellers: [govSafe.toLowerCase(), guardian.toLowerCase()], delaySeconds: GOVERNANCE_DELAY_SECONDS, block: C.OysBioTimelock.block }];
G.treasury = [
  { address: timelock.toLowerCase(), label: 'Treasury timelock (testnet demo)', kind: 'timelock' },
  { address: govSafe.toLowerCase(), label: 'Governance Safe (testnet demo)', kind: 'safe' },
];
G.pausable = [{ address: C.OysBioMultiSenderV2.address, name: 'Multi-Send V2', admin: timelock.toLowerCase(), guardian: guardian.toLowerCase(), block: C.OysBioMultiSenderV2.block }];
writeRegistry(net, reg);

if (a.has('demo')) {
  async function viaSafe(tx, note, signers) {
    const st = await (await fetch(`${API}/multisig/safe/${govSafe}`)).json();
    const t = normalizeTx({ ...tx, nonce: BigInt(st.nonce) });
    const td = safeTxTypedData({ chainId: net.info.chainId, safe: govSafe, tx: t });
    const sigs = [];
    for (const o of signers) {
      const signature = await o.signTypedData(td);
      sigs.push({ owner: o.address, signature });
      const body = sigs.length === 1
        ? { safe: govSafe, tx: { to: t.to, value: t.value.toString(), data: t.data, operation: 0, nonce: t.nonce.toString() }, signature, note }
        : { safeTxHash: safeTxHash({ chainId: net.info.chainId, safe: govSafe, tx: t }), signature };
      const r = await fetch(`${API}/multisig/${sigs.length === 1 ? 'propose' : 'sign'}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(EXPLORER).origin }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${note}: ${(await r.json()).error}`);
    }
    const c = execCall({ safe: govSafe, tx: t, signatures: packSignatures(sigs, { threshold: 2 }).signatures });
    const r = await wait(await wallet(net, owners[0]).sendTransaction({ to: c.to, data: c.data }));
    if (!parseEventLogs({ abi: SAFE_ABI, logs: r.logs, eventName: 'ExecutionSuccess' }).length) throw new Error(`${note}: Safe execution failed`);
    return r;
  }
  const grantTitle = 'Testnet demo grant: 1 tOYS to owner 3';
  const grant = scheduleTx({ timelock, action: actions.sendNative({ to: owners[2].address, amount: '1' }), salt: saltOf(grantTitle) });
  const r1 = await viaSafe({ to: grant.to, value: 0n, data: grant.data }, grantTitle, [owners[0], owners[1]]);
  console.log(`queued "${grantTitle}" (${grant.id}) in block ${r1.blockNumber}: executable in 48 hours by anyone`);
  const badTitle = 'Testnet demo: payment the guardian cancels';
  const bad = scheduleTx({ timelock, action: actions.sendNative({ to: '0x000000000000000000000000000000000000dEaD', amount: '50' }), salt: saltOf(badTitle) });
  await viaSafe({ to: bad.to, value: 0n, data: bad.data }, badTitle, [owners[0], owners[2]]);
  const c = cancelTx({ timelock, id: bad.id });
  const gt = normalizeTx({ to: c.to, value: 0n, data: c.data, nonce: await net.pub.readContract({ address: guardian, abi: SAFE_ABI, functionName: 'nonce' }) });
  const gsig = await owners[1].signTypedData(safeTxTypedData({ chainId: net.info.chainId, safe: guardian, tx: gt }));
  const gc = execCall({ safe: guardian, tx: gt, signatures: packSignatures([{ owner: owners[1].address, signature: gsig }], { threshold: 1 }).signatures });
  const r3 = await wait(await wallet(net, owners[1]).sendTransaction({ to: gc.to, data: gc.data }));
  console.log(`guardian cancelled "${badTitle}" in block ${r3.blockNumber}`);
}
console.log('Next: node scripts/verify.mjs --network testnet');
