// Vendors the AMM behind the OysBio DEX (Swap and Liquidity): Uniswap V2 (core 1.0.1, periphery 1.1.0-beta.0, lib 1.1.1,
// GPL-3.0-or-later), compiled with the compilers and settings Uniswap used (solc 0.5.16 and 0.6.6, optimizer 999999 runs,
// EVM istanbul).
//
//   node scripts/vendor-swap.mjs
//
// Step 1 proves the toolchain: the unchanged sources, fetched with npm pack and checked against the lockfile integrity,
// compile to exactly the bytecode Uniswap published (core: byte for byte including metadata; periphery: the published
// build has no metadata, so the trailing metadata hash is left out of the comparison).
// Step 2 applies three edits and nothing else:
//   1. UniswapV2ERC20.sol: the LP token is called "OysBio LP" (OYS-LP) instead of "Uniswap V2" (UNI-V2).
//   2. WETH9.sol becomes WOYS.sol: contract WOYS, "Wrapped OYS" (WOYS) instead of WETH9 "Wrapped Ether" (WETH).
//   3. UniswapV2Library.sol: the pair init code hash is the hash of the edited pair.
// The result goes to contracts/vendor/uniswap-v2/ with PROVENANCE.json and the two standard JSON inputs used for
// verification on the explorer. Do not edit those files by hand; re-run this script.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { keccak256 } from 'viem';
import { ROOT } from './net.mjs';

const require = createRequire(path.join(ROOT, 'contracts', 'package.json'));
const wrapper = require('solc/wrapper');
const OUT = path.join(ROOT, 'contracts', 'vendor', 'uniswap-v2');
const SOLC_CACHE = path.join(ROOT, 'explorer', 'data', 'solc');
const BIN_URL = 'https://binaries.soliditylang.org/bin/';
const LP = { name: 'OysBio DeFi LP', symbol: 'OYS-LP' };
const WRAPPED = { contract: 'WOYS', name: 'Wrapped OYS', symbol: 'WOYS' };

const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'package-lock.json'), 'utf8')).packages;
const PKGS = {
  core: { spec: '@uniswap/v2-core@1.0.1', lock: 'node_modules/@uniswap/v2-core' },
  periphery: { spec: '@uniswap/v2-periphery@1.1.0-beta.0', lock: 'node_modules/@uniswap/v2-periphery' },
  lib: { spec: '@uniswap/lib@1.1.1', lock: 'node_modules/@uniswap/lib' },
};
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// 1. packages
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-vendor-'));
const pkgDir = {};
const provenance = { packages: {}, license: 'GPL-3.0-or-later', source: 'https://github.com/Uniswap/v2-core (v1.0.1), https://github.com/Uniswap/v2-periphery (v1.1.0-beta.0), https://github.com/Uniswap/solidity-lib (v1.1.1)' };
for (const [key, p] of Object.entries(PKGS)) {
  const want = lock[p.lock] && lock[p.lock].integrity;
  if (!want) throw new Error(`${p.spec} is not in package-lock.json`);
  const dir = path.join(tmp, key);
  fs.mkdirSync(dir);
  const meta = JSON.parse(npm(['pack', p.spec, '--json'], dir))[0];
  const tgz = path.join(dir, meta.filename);
  const sri = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(tgz)).digest('base64');
  if (sri !== want) throw new Error(`${p.spec}: tarball ${sri} does not match the lockfile ${want}`);
  execFileSync('tar', ['xzf', meta.filename], { cwd: dir });
  pkgDir[key] = path.join(dir, 'package');
  provenance.packages[key] = { spec: p.spec, integrity: sri, tarball: meta.filename };
  console.log(`${p.spec.padEnd(36)} integrity matches the lockfile`);
}

// 2. compilers (the same files the explorer's verifier uses)
fs.mkdirSync(SOLC_CACHE, { recursive: true });
async function fetchBuf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
const listFile = path.join(SOLC_CACHE, 'list.json');
if (!fs.existsSync(listFile)) fs.writeFileSync(listFile, await fetchBuf(BIN_URL + 'list.json'));
const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
async function solc(release) {
  const file = list.releases[release];
  const build = list.builds.find((b) => b.path === file);
  if (!build) throw new Error(`solc ${release} is not in list.json`);
  const local = path.join(SOLC_CACHE, file);
  if (!fs.existsSync(local)) fs.writeFileSync(local, await fetchBuf(BIN_URL + file));
  const got = '0x' + sha256(fs.readFileSync(local));
  if (got !== build.sha256) throw new Error(`${file}: sha256 ${got}, list.json says ${build.sha256}`);
  return { compiler: wrapper(require(local)), version: 'v' + build.longVersion, file, sha256: build.sha256 };
}
const SOLC = { core: await solc('0.5.16'), periphery: await solc('0.6.6') };

// 3. sources
const read = (key, rel) => fs.readFileSync(path.join(pkgDir[key], rel), 'utf8');
function coreSources() {
  const out = {};
  for (const rel of fs.readdirSync(path.join(pkgDir.core, 'contracts'), { recursive: true })) {
    const p = String(rel).replace(/\\/g, '/');
    if (p.endsWith('.sol') && !p.startsWith('test/')) out[`contracts/${p}`] = { content: read('core', `contracts/${p}`) };
  }
  return out;
}
// The periphery sources a contract needs, followed through its imports (npm imports map to the packages).
function peripherySources(entries) {
  const out = {};
  const load = (key) => {
    if (key.startsWith('@uniswap/v2-core/')) return read('core', key.slice('@uniswap/v2-core/'.length));
    if (key.startsWith('@uniswap/lib/')) return read('lib', key.slice('@uniswap/lib/'.length));
    return read('periphery', key);
  };
  const visit = (key) => {
    if (out[key]) return;
    out[key] = { content: load(key) };
    for (const m of out[key].content.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const imp = m[1];
      visit(imp.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(key), imp)) : imp);
    }
  };
  entries.forEach(visit);
  return out;
}
const settings = () => ({
  optimizer: { enabled: true, runs: 999999 },
  evmVersion: 'istanbul',
  outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'metadata'] } },
});
function compile(which, sources) {
  const input = { language: 'Solidity', sources, settings: settings() };
  const out = JSON.parse(SOLC[which].compiler.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(`${which}: ${errors.map((e) => e.formattedMessage).join('\n')}`);
  return { input, out };
}
const contract = (res, file, name) => {
  const c = res.out.contracts[file] && res.out.contracts[file][name];
  if (!c) throw new Error(`${file}:${name} missing from the output`);
  return c;
};
// The trailing CBOR metadata of a bytecode (its length is in the last two bytes).
const stripMeta = (hex) => {
  const h = hex.replace(/^0x/, '');
  const len = parseInt(h.slice(-4), 16);
  return h.slice(0, h.length - (len + 2) * 2);
};
const published = (key, file) => {
  const j = JSON.parse(fs.readFileSync(path.join(pkgDir[key], 'build', file), 'utf8'));
  return String(j.bytecode || j.evm.bytecode.object).replace(/^0x/, '');
};

// 4. proof: unchanged sources give the published bytecode
const proof = {};
{
  const res = compile('core', coreSources());
  for (const name of ['UniswapV2Factory', 'UniswapV2Pair']) {
    const ours = contract(res, `contracts/${name}.sol`, name).evm.bytecode.object;
    const theirs = published('core', `${name}.json`);
    if (ours !== theirs) throw new Error(`${name}: unchanged sources do not reproduce the published bytecode`);
    proof[name] = { comparison: 'exact, including metadata', bytecodeKeccak256: keccak256('0x' + ours) };
  }
  const pairHash = keccak256('0x' + contract(res, 'contracts/UniswapV2Pair.sol', 'UniswapV2Pair').evm.bytecode.object);
  const lib = read('periphery', 'contracts/libraries/UniswapV2Library.sol');
  if (!lib.includes(pairHash.slice(2))) throw new Error(`the published library does not carry the published pair hash ${pairHash}`);
  proof.publishedInitCodeHash = pairHash;
  const per = compile('periphery', peripherySources(['contracts/UniswapV2Router02.sol', 'contracts/test/WETH9.sol']));
  for (const [file, name, json] of [['contracts/UniswapV2Router02.sol', 'UniswapV2Router02', 'UniswapV2Router02.json'], ['contracts/test/WETH9.sol', 'WETH9', 'WETH9.json']]) {
    const ours = stripMeta(contract(per, file, name).evm.bytecode.object);
    const theirs = stripMeta(published('periphery', json));
    if (ours !== theirs) throw new Error(`${name}: unchanged sources do not reproduce the published bytecode`);
    proof[name] = { comparison: 'exact apart from the trailing metadata hash (the published build carries none of its metadata)', bytecodeKeccak256WithoutMetadata: keccak256('0x' + ours) };
  }
  for (const [k, v] of Object.entries(proof)) if (typeof v === 'object') console.log(`${k.padEnd(20)} unchanged source = published bytecode (${v.comparison.split(',')[0].split(' (')[0]})`);
}

// 5. the three edits
const edits = [];
function edit(sources, key, from, to, why) {
  const s = sources[key].content;
  const n = s.split(from).length - 1;
  if (n !== 1) throw new Error(`${key}: expected "${from}" once, found ${n} times`);
  sources[key] = { content: s.replace(from, to) };
  edits.push({ file: key, before: from, after: to, why });
}
const core = coreSources();
edit(core, 'contracts/UniswapV2ERC20.sol', "string public constant name = 'Uniswap V2';", `string public constant name = '${LP.name}';`, 'LP token name shown in wallets and on the explorer');
edit(core, 'contracts/UniswapV2ERC20.sol', "string public constant symbol = 'UNI-V2';", `string public constant symbol = '${LP.symbol}';`, 'LP token symbol');
const coreRes = compile('core', core);
const pair = contract(coreRes, 'contracts/UniswapV2Pair.sol', 'UniswapV2Pair');
const INIT = keccak256('0x' + pair.evm.bytecode.object);

const per = peripherySources(['contracts/UniswapV2Router02.sol', 'contracts/test/WETH9.sol']);
per['contracts/WOYS.sol'] = per['contracts/test/WETH9.sol'];
delete per['contracts/test/WETH9.sol'];
edits.push({ file: 'contracts/WOYS.sol', before: 'contracts/test/WETH9.sol', after: 'contracts/WOYS.sol', why: 'file moved out of test/ and named after the contract' });
edit(per, 'contracts/WOYS.sol', 'contract WETH9 {', `contract ${WRAPPED.contract} {`, 'contract name shown on the explorer');
edit(per, 'contracts/WOYS.sol', 'string public name     = "Wrapped Ether";', `string public name     = "${WRAPPED.name}";`, 'wrapped coin name');
edit(per, 'contracts/WOYS.sol', 'string public symbol   = "WETH";', `string public symbol   = "${WRAPPED.symbol}";`, 'wrapped coin symbol');
edit(per, 'contracts/libraries/UniswapV2Library.sol', proof.publishedInitCodeHash.slice(2), INIT.slice(2), 'CREATE2 init code hash of the edited pair, so the router finds the pairs this factory creates');
const perRes = compile('periphery', per);

// 6. checks on the result
const router = contract(perRes, 'contracts/UniswapV2Router02.sol', 'UniswapV2Router02');
if (!router.evm.bytecode.object.includes(INIT.slice(2))) throw new Error('the router does not carry the new init code hash');
if (router.evm.bytecode.object.includes(proof.publishedInitCodeHash.slice(2))) throw new Error('the router still carries the published init code hash');
const factory = contract(coreRes, 'contracts/UniswapV2Factory.sol', 'UniswapV2Factory');
if (!factory.evm.bytecode.object.includes(pair.evm.bytecode.object)) throw new Error('the factory does not deploy the edited pair');
const woys = contract(perRes, 'contracts/WOYS.sol', 'WOYS');
// The Paris-era opcode set is guaranteed by the compilers themselves: PUSH0 arrived in solc 0.8.20 (shanghai target),
// MCOPY and TLOAD/TSTORE in 0.8.24 (cancun). A byte scan would misread the pair's creation code that the factory
// carries as data, so the versions are checked instead.
for (const s of Object.values(SOLC)) if (!/^v0\.[56]\./.test(s.version)) throw new Error(`unexpected compiler ${s.version}`);
if (!woys) throw new Error('WOYS missing');

// 7. write
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const write = (file, obj) => {
  fs.writeFileSync(path.join(OUT, file), JSON.stringify(obj, null, 2) + '\n');
  return sha256(fs.readFileSync(path.join(OUT, file)));
};
const stdCore = { language: 'Solidity', sources: core, settings: settings() };
const stdPer = { language: 'Solidity', sources: per, settings: settings() };
provenance.compilers = { core: { version: SOLC.core.version, sha256: SOLC.core.sha256 }, periphery: { version: SOLC.periphery.version, sha256: SOLC.periphery.sha256 } };
provenance.settings = { optimizer: { enabled: true, runs: 999999 }, evmVersion: 'istanbul' };
provenance.reproduction = proof;
provenance.edits = edits;
provenance.initCodeHash = INIT;
provenance.files = {
  'standard-input-core.json': write('standard-input-core.json', stdCore),
  'standard-input-periphery.json': write('standard-input-periphery.json', stdPer),
};
for (const [name, c, sourceName, which] of [
  ['UniswapV2Factory', factory, 'contracts/UniswapV2Factory.sol', 'core'],
  ['UniswapV2Pair', pair, 'contracts/UniswapV2Pair.sol', 'core'],
  ['UniswapV2Router02', router, 'contracts/UniswapV2Router02.sol', 'periphery'],
  ['WOYS', woys, 'contracts/WOYS.sol', 'periphery'],
]) {
  provenance.files[`${name}.json`] = write(`${name}.json`, {
    contractName: name, sourceName, compiler: { version: SOLC[which].version, settings: provenance.settings },
    standardJsonInput: `standard-input-${which}.json`, abi: c.abi,
    bytecode: '0x' + c.evm.bytecode.object, deployedBytecode: '0x' + c.evm.deployedBytecode.object,
  });
}
provenance.note = 'Uniswap V2 with the three edits listed above and nothing else. GPL-3.0-or-later; "Uniswap" is a trademark of Uniswap Labs and is not used in the OysBio product name.';
write('PROVENANCE.json', provenance);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\npair init code hash ${INIT}`);
console.log(`written to ${path.relative(ROOT, OUT)}: ${Object.keys(provenance.files).join(', ')}, PROVENANCE.json`);
