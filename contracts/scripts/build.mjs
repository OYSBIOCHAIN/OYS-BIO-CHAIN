import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const solc = require('solc');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'artifacts');

export const SETTINGS = {
  optimizer: { enabled: true, runs: 200 },
  evmVersion: 'paris',
  outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'evm.gasEstimates', 'metadata'] } },
};

function readImport(p) {
  const candidates = [path.join(ROOT, p), path.join(ROOT, 'node_modules', p)];
  for (const c of candidates) {
    const full = path.resolve(c);
    if (!full.startsWith(ROOT)) continue;
    if (fs.existsSync(full)) return { contents: fs.readFileSync(full, 'utf8') };
  }
  return { error: `File not found: ${p}` };
}

function compile(entries) {
  const sources = Object.fromEntries(entries.map((e) => [e, { content: fs.readFileSync(path.join(ROOT, e), 'utf8') }]));
  const input = { language: 'Solidity', sources, settings: SETTINGS };
  const out = JSON.parse(solc.compile(JSON.stringify(input), { import: readImport }));
  const errors = (out.errors || []).filter((e) => e.severity === 'error');
  for (const w of (out.errors || []).filter((e) => e.severity !== 'error')) console.warn(w.formattedMessage.trim());
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  const used = Object.keys(out.sources);
  const fullInput = {
    language: 'Solidity',
    sources: Object.fromEntries(used.map((s) => [s, { content: sources[s] ? sources[s].content : readImport(s).contents }])),
    settings: { optimizer: SETTINGS.optimizer, evmVersion: SETTINGS.evmVersion, outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'metadata'] } } },
  };
  return { out, fullInput };
}

export function build() {
  fs.mkdirSync(OUT, { recursive: true });
  const version = solc.version();
  const longVersion = 'v' + version.replace(/\.Emscripten\.clang$/, '');
  const written = [];
  for (const [entries, names] of [
    [['src/OysBioMultiSender.sol'], ['OysBioMultiSender']],
    [['src/OysBioVesting.sol'], ['OysBioVesting']],
    [['src/OysBioGrantVesting.sol'], ['OysBioGrantVesting']],
    [['test/mocks/GrantVestingMocks.sol'], ['ForceSend', 'RejectingGrantor']],
    [['src/OysBioMultiSenderV2.sol'], ['OysBioMultiSenderV2']],
    [['src/OysBioFeeVault.sol'], ['OysBioFeeVault']],
    [['src/OysBioTimelock.sol'], ['OysBioTimelock']],
    [['src/OysBioClaim.sol'], ['OysBioClaim']],
    [['src/OysBioMining.sol'], ['OysBioMining']],
    [['src/OysBioBoosterShop.sol'], ['OysBioBoosterShop']],
    [['src/OysBioValidatorStaking.sol'], ['OysBioValidatorStaking']],
    [['test/mocks/StakingMocks.sol'], ['StakingReentrant']],
    [['src/OysBioHolderStaking.sol'], ['OysBioHolderStaking']],
    [['src/OysBioNFTMarket.sol'], ['OysBioNFTMarket']],
    [['test/mocks/HolderStakingMocks.sol'], ['HolderStakingReentrant']],
    [['test/mocks/MiningMocks.sol'], ['MiningReentrant']],
    [['test/mocks/Mocks.sol'], ['MockERC20', 'RevertingToken', 'FalseReturnToken', 'NoReturnToken', 'ReentrantToken', 'ReentrantRecipient', 'RejectingRecipient', 'VestingReentrant', 'ClaimReentrant']],
    [['test/mocks/Tokens.sol'], ['PermitToken', 'SimpleToken', 'Vault4626', 'Vault4626Offset', 'Items721', 'Items1155']],
    [['test/mocks/MetaNft.sol'], ['ItemsWithUri']],
    [['src/studio/OysBioStudioToken.sol'], ['OysBioStudioToken']],
    [['src/studio/OysBioStudioNFT.sol'], ['OysBioStudioNFT']],
    [['src/studio/OysBioStudioVesting.sol'], ['OysBioStudioVesting']],
    [['src/testnet/OysBioTestAsset.sol'], ['OysBioTestAsset']],
    [['src/OysBioSwapBridge.sol'], ['OysBioSwapBridge']],
    [['test/mocks/SwapBridgeMocks.sol'], ['MockWarpRoute', 'SwapBridgeReentrantToken', 'FeeOnTransferToken', 'NoReceiveCaller']],
    [['src/intents/OysBioIntents.sol'], ['OysBioIntents']],
    [['src/intents/OysBioIntentDeposits.sol'], ['OysBioIntentDeposits', 'IntentDepositAccount']],
    [['src/intents/OysBioRouterDeposits.sol'], ['OysBioRouterDeposits', 'RouterDepositAccount']],
    [['test/mocks/RouterDepositMocks.sol'], ['CallbackRecipient']],
    [['test/mocks/IntentsMocks.sol'], ['MockShieldPool', 'MockShieldEntrypoint', 'MockTokenShieldPool', 'MockTokenShieldEntrypoint']],
    [['src/intents/OysBioRemoteDeposits.sol'], ['OysBioRemoteDeposits', 'RemoteDepositAccount']],
    [['test/mocks/RemoteDepositMocks.sol'], ['MockSpokePool', 'MockNativeWarp']],
    [['test/mocks/RemoteDepositProbe.sol'], ['RemoteDepositProbe']],
  ]) {
    const { out, fullInput } = compile(entries);
    for (const name of names) {
      const file = Object.keys(out.contracts).find((f) => out.contracts[f][name]);
      const c = out.contracts[file][name];
      const art = {
        contractName: name,
        sourceName: file,
        compiler: { version: longVersion, settings: { optimizer: SETTINGS.optimizer, evmVersion: SETTINGS.evmVersion } },
        abi: c.abi,
        bytecode: '0x' + c.evm.bytecode.object,
        deployedBytecode: '0x' + c.evm.deployedBytecode.object,
        gasEstimates: c.evm.gasEstimates,
        sourceSha256: crypto.createHash('sha256').update(fullInput.sources[file].content).digest('hex'),
        standardJsonInput: fullInput,
      };
      fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(art, null, 2));
      written.push(`${name} (${(c.evm.deployedBytecode.object.length / 2).toLocaleString()} bytes runtime)`);
    }
  }
  const ms = JSON.parse(fs.readFileSync(path.join(OUT, 'OysBioMultiSender.json'), 'utf8'));
  if (ms.compiler.settings.evmVersion !== 'paris') throw new Error('OysBioMultiSender must be compiled for the paris EVM');
  for (const n of ['OysBioVesting', 'OysBioGrantVesting', 'OysBioMultiSenderV2', 'OysBioTimelock', 'OysBioClaim']) {
    const a = JSON.parse(fs.readFileSync(path.join(OUT, `${n}.json`), 'utf8'));
    if (a.compiler.settings.evmVersion !== 'paris') throw new Error(`${n} must be compiled for the paris EVM`);
  }
  const abiFile = path.join(ROOT, '..', 'explorer', 'web', 'src', 'lib', 'multisend-abi.js');
  const ms2 = JSON.parse(fs.readFileSync(path.join(OUT, 'OysBioMultiSenderV2.json'), 'utf8'));
  const abiJs = `// Generated by contracts/scripts/build.mjs from OysBioMultiSenderV2 ${ms2.compiler.version} (a superset of version 1). Do not edit.\nexport const MULTISEND_ABI = ${JSON.stringify(ms2.abi, null, 2)};\n`;
  // The public source repository has the explorer's shared libraries (explorer/web/src/lib) but not the explorer
  // server (explorer/lib), so the Studio files are only written in the full project tree.
  if (fs.existsSync(path.dirname(abiFile)) && (!fs.existsSync(abiFile) || fs.readFileSync(abiFile, 'utf8') !== abiJs)) fs.writeFileSync(abiFile, abiJs);
  if (fs.existsSync(path.join(ROOT, '..', 'explorer', 'lib'))) exportStudio(longVersion);
  if (fs.existsSync(path.dirname(abiFile))) exportIntentsAccount(longVersion);
  console.log(`solc ${longVersion}, evm ${SETTINGS.evmVersion}, optimizer runs ${SETTINGS.optimizer.runs}`);
  for (const w of written) console.log('  ' + w);
  return { longVersion };
}

// OysBio Intents: the private bridge page recomputes every deposit address it is given from the quote terms (CREATE2 of
// the factory with this creation code), so a server can never hand it an address bound to other terms.
function exportIntentsAccount(longVersion) {
  const a = JSON.parse(fs.readFileSync(path.join(OUT, 'IntentDepositAccount.json'), 'utf8'));
  if (a.compiler.settings.evmVersion !== 'paris') throw new Error('IntentDepositAccount must be compiled for the paris EVM');
  // router mode (no solver inventory): deposit addresses of OysBioRouterDeposits
  const r = JSON.parse(fs.readFileSync(path.join(OUT, 'RouterDepositAccount.json'), 'utf8'));
  if (r.compiler.settings.evmVersion !== 'paris') throw new Error('RouterDepositAccount must be compiled for the paris EVM');
  // remote deposit addresses on Base (OysBioRemoteDeposits: on through Across, or into the OysBio bridge)
  const m = JSON.parse(fs.readFileSync(path.join(OUT, 'RemoteDepositAccount.json'), 'utf8'));
  if (m.compiler.settings.evmVersion !== 'paris') throw new Error('RemoteDepositAccount must be compiled for the paris EVM');
  const file = path.join(ROOT, '..', 'explorer', 'web', 'src', 'lib', 'intents-account.js');
  const s = `// Generated by contracts/scripts/build.mjs from IntentDepositAccount, RouterDepositAccount and RemoteDepositAccount ${longVersion} (paris). Do not edit.\nexport const ACCOUNT_CREATION_CODE = '${a.bytecode}';\nexport const ROUTER_ACCOUNT_CREATION_CODE = '${r.bytecode}';\nexport const REMOTE_ACCOUNT_CREATION_CODE = '${m.bytecode}';\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== s) fs.writeFileSync(file, s);
}

// OysBio Studio (app.oys.bio/create): the page deploys these templates from the user's wallet, and the
// explorer verifies a deployment automatically when its creation code is exactly a template's. The page
// gets ABI + creation bytecode; the explorer also gets the sources and settings it publishes as verified.
const STUDIO = { token: 'OysBioStudioToken', nft: 'OysBioStudioNFT', vesting: 'OysBioStudioVesting' };
function exportStudio(longVersion) {
  const web = { compiler: longVersion, templates: {} };
  const server = { compiler: longVersion, settings: { optimizer: SETTINGS.optimizer, evmVersion: SETTINGS.evmVersion }, templates: {} };
  for (const [key, name] of Object.entries(STUDIO)) {
    const a = JSON.parse(fs.readFileSync(path.join(OUT, `${name}.json`), 'utf8'));
    if (a.compiler.settings.evmVersion !== 'paris') throw new Error(`${name} must be compiled for the paris EVM`);
    web.templates[key] = { contractName: name, abi: a.abi, bytecode: a.bytecode };
    server.templates[name] = {
      key, file: a.sourceName, bytecode: a.bytecode, abi: a.abi,
      sources: Object.fromEntries(Object.entries(a.standardJsonInput.sources).map(([k, v]) => [k, v.content])),
    };
  }
  const write = (file, obj) => {
    const s = JSON.stringify(obj) + '\n';
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== s) fs.writeFileSync(file, s);
  };
  write(path.join(ROOT, '..', 'explorer', 'web', 'src', 'lib', 'studio-templates.json'), web);
  write(path.join(ROOT, '..', 'explorer', 'lib', 'studio-sources.json'), server);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
