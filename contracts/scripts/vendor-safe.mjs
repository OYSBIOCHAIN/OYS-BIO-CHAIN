import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { keccak256 } from 'viem';
import { ROOT } from './net.mjs';

const PKG = '@safe-global/safe-contracts@1.4.1';
const INTEGRITY = 'sha512-fP1jewywSwsIniM04NsqPyVRFKPMAuirC3ftA/TA4X3Zc5EnwQp/UCJUU2PL/37/z/jMo8UUaJ+pnFNWmMU7dQ==';
const DEPLOYMENTS = '@safe-global/safe-deployments@1.37.67';
const CONTRACTS = {
  SafeL2: 'safe_l2',
  SafeProxyFactory: 'safe_proxy_factory',
  CompatibilityFallbackHandler: 'compatibility_fallback_handler',
  MultiSendCallOnly: 'multi_send_call_only',
};
const PROXY = 'SafeProxy';
const OUT = path.join(ROOT, 'contracts', 'vendor', 'safe-1.4.1');
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-vendor-'));
try {
  const meta = JSON.parse(npm(['pack', PKG, '--json'], tmp))[0];
  if (meta.integrity !== INTEGRITY) throw new Error(`${PKG} integrity ${meta.integrity}, expected ${INTEGRITY}`);
  const tgz = path.join(tmp, meta.filename);
  const sri = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(tgz)).digest('base64');
  if (sri !== INTEGRITY) throw new Error(`tarball sha512 ${sri} does not match ${INTEGRITY}`);
  execFileSync('tar', ['xzf', meta.filename], { cwd: tmp });
  const dmeta = JSON.parse(npm(['pack', DEPLOYMENTS, '--json'], tmp))[0];
  fs.mkdirSync(path.join(tmp, 'dep'));
  execFileSync('tar', ['xzf', path.join('..', dmeta.filename)], { cwd: path.join(tmp, 'dep') });

  const arts = path.join(tmp, 'package', 'build', 'artifacts', 'contracts');
  const findArt = (name) => {
    for (const dir of fs.readdirSync(arts, { recursive: true })) {
      const p = path.join(arts, dir);
      if (path.basename(p) === `${name}.json` && !p.includes(`${path.sep}test${path.sep}`)) return p;
    }
    throw new Error(`artifact ${name} not found`);
  };
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const provenance = {
    package: PKG, integrity: INTEGRITY, tarball: meta.filename, license: 'LGPL-3.0-only',
    source: 'https://github.com/safe-global/safe-smart-account/tree/v1.4.1',
    deploymentsReference: DEPLOYMENTS, compiler: null, contracts: {},
    note: 'Runtime bytecode equals Safe canonical deployments on Ethereum (codeHash). Unmodified; do not edit these files.',
  };
  let buildInfo = null;
  for (const [name, asset] of Object.entries(CONTRACTS)) {
    const file = findArt(name);
    const a = JSON.parse(fs.readFileSync(file, 'utf8'));
    const dbg = JSON.parse(fs.readFileSync(file.replace(/\.json$/, '.dbg.json'), 'utf8'));
    const bi = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), dbg.buildInfo), 'utf8'));
    if (buildInfo && buildInfo.id !== bi.id) throw new Error('contracts come from different builds');
    buildInfo = bi;
    const dep = JSON.parse(fs.readFileSync(path.join(tmp, 'dep', 'package', 'dist', 'assets', 'v1.4.1', `${asset}.json`), 'utf8'));
    const canon = dep.deployments.canonical;
    const codeHash = keccak256(a.deployedBytecode);
    if (codeHash !== canon.codeHash) throw new Error(`${name}: runtime code hash ${codeHash} differs from canonical ${canon.codeHash}`);
    const outFile = path.join(OUT, `${name}.json`);
    fs.writeFileSync(outFile, JSON.stringify({ contractName: a.contractName, sourceName: a.sourceName, abi: a.abi, bytecode: a.bytecode, deployedBytecode: a.deployedBytecode }, null, 2) + '\n');
    provenance.contracts[name] = {
      sourceName: a.sourceName, runtimeCodeHash: codeHash, canonicalEthereum: canon.address,
      fileSha256: crypto.createHash('sha256').update(fs.readFileSync(outFile)).digest('hex'),
    };
    console.log(`${name.padEnd(30)} code hash ${codeHash.slice(0, 18)}... = Safe canonical (${canon.address})`);
  }
  {
    const file = findArt(PROXY);
    const a = JSON.parse(fs.readFileSync(file, 'utf8'));
    const factory = JSON.parse(fs.readFileSync(path.join(OUT, 'SafeProxyFactory.json'), 'utf8'));
    if (!factory.deployedBytecode.toLowerCase().includes(a.bytecode.slice(2).toLowerCase())) throw new Error('SafeProxy creation code is not the one SafeProxyFactory deploys');
    const outFile = path.join(OUT, PROXY + '.json');
    fs.writeFileSync(outFile, JSON.stringify({ contractName: a.contractName, sourceName: a.sourceName, abi: a.abi, bytecode: a.bytecode, deployedBytecode: a.deployedBytecode }, null, 2) + '\n');
    provenance.contracts[PROXY] = {
      sourceName: a.sourceName, runtimeCodeHash: keccak256(a.deployedBytecode), createdBy: 'SafeProxyFactory (creation code embedded in the canonical factory)',
      fileSha256: crypto.createHash('sha256').update(fs.readFileSync(outFile)).digest('hex'),
    };
    console.log(`${PROXY.padEnd(30)} creation code embedded in SafeProxyFactory: ok`);
  }
  provenance.compiler = { version: `v${buildInfo.solcLongVersion}`, settings: buildInfo.input.settings };
  fs.writeFileSync(path.join(OUT, 'standard-input.json'), JSON.stringify({ language: buildInfo.input.language, sources: buildInfo.input.sources, settings: buildInfo.input.settings }) + '\n');
  provenance.standardInputSha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(OUT, 'standard-input.json'))).digest('hex');
  fs.writeFileSync(path.join(OUT, 'PROVENANCE.json'), JSON.stringify(provenance, null, 2) + '\n');
  console.log(`vendor/safe-1.4.1: ${Object.keys(CONTRACTS).length} contracts, solc ${buildInfo.solcLongVersion}, ${Object.keys(buildInfo.input.sources).length} source files`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
