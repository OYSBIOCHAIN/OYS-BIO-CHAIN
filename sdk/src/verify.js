import fs from 'node:fs';
import path from 'node:path';

const BUILD_HINT = 'build with build info: Foundry "build_info = true" in foundry.toml (or forge build --build-info), Hardhat "npx hardhat compile"';

export function findBuildInfo({ buildInfoDir, contract }) {
  const spec = String(contract || '').replace(/\\/g, '/');
  const at = spec.lastIndexOf(':');
  const file = at > 0 ? spec.slice(0, at) : '';
  const name = at > 0 ? spec.slice(at + 1) : '';
  if (!file || !name) throw new Error('contract must look like "src/Token.sol:Token"');
  if (!fs.existsSync(buildInfoDir)) throw new Error(`${buildInfoDir} not found: ${BUILD_HINT}`);
  const hits = [];
  let withInput = 0;
  for (const f of fs.readdirSync(buildInfoDir).filter((x) => x.endsWith('.json'))) {
    const bi = JSON.parse(fs.readFileSync(path.join(buildInfoDir, f), 'utf8'));
    const input = bi.input;
    if (!input || !input.sources) continue;
    withInput++;
    // Hardhat 3 names the project's own files "project/<path>"
    const key = [file, `project/${file}`].find((k) => Object.hasOwn(input.sources, k));
    if (!key) continue;
    const out = bi.output && bi.output.contracts && bi.output.contracts[key];
    if (out && !out[name]) continue;
    const raw = String(bi.solcLongVersion || bi.solcVersion || (input.version) || '').replace(/^v/, '');
    const long = raw.match(/^\d+\.\d+\.\d+(?:-[\w.]+)?\+commit\.[0-9a-f]{8}/);
    const release = (raw.match(/^\d+\.\d+\.\d+/) || [null])[0];
    hits.push({ standardJson: { language: input.language || 'Solidity', sources: input.sources, settings: input.settings }, compilerVersion: long ? `v${long[0]}` : null, release, contractName: `${key}:${name}`, mtime: fs.statSync(path.join(buildInfoDir, f)).mtimeMs });
  }
  if (!hits.length) throw new Error(withInput ? `No build info in ${buildInfoDir} contains ${file}:${name}` : `The files in ${buildInfoDir} hold no compiler input: ${BUILD_HINT}`);
  hits.sort((a, b) => b.mtime - a.mtime);
  const { mtime, ...hit } = hits[0];
  if (!hit.compilerVersion && !hit.release) throw new Error('The build info has no compiler version');
  return hit;
}

export async function verifyContract({ explorer, account, address, contract, buildInfoDir, standardJson, compilerVersion }) {
  const bi = standardJson ? { standardJson, compilerVersion, contractName: contract } : findBuildInfo({ buildInfoDir, contract });
  if (!bi.compilerVersion && bi.release) {
    const { versions } = await explorer.solcVersions();
    const v = versions.find((x) => x.release === bi.release);
    if (!v) throw new Error(`Compiler ${bi.release} is not offered by the explorer`);
    bi.compilerVersion = v.version;
  }
  if (!bi.compilerVersion) throw new Error('Pass compilerVersion, for example "v0.8.28+commit.7893614a"');
  const me = await explorer.me().catch(() => ({ address: null }));
  if (!me.address || me.address.toLowerCase() !== account.address.toLowerCase()) await explorer.signIn(account);
  try {
    return await explorer.verify({ address, compilerVersion: bi.compilerVersion, contractName: bi.contractName, standardJson: bi.standardJson });
  } catch (e) {
    // 409: already verified. Only an exact match counts as done; a partial match stays an error (this build did not
    // match exactly either).
    if (e.status === 409) {
      const c = await explorer.contract(address).catch(() => null);
      if (c && c.match === 'exact') return { ok: true, address: address.toLowerCase(), match: 'exact', alreadyVerified: true };
    }
    throw e;
  }
}
