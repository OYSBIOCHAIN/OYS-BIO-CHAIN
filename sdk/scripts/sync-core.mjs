import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', '..', 'explorer', 'web', 'src', 'lib');
const DST = path.resolve(HERE, '..', 'src', 'core');
const HEADER = '// Copied from explorer/web/src/lib by sdk/scripts/sync-core.mjs. Do not edit here.\n';
const check = process.argv.includes('--check');
fs.mkdirSync(DST, { recursive: true });
let stale = 0;
for (const f of ['multisend-core.js', 'multisend-abi.js', 'multisig-core.js', 'governance-core.js']) {
  const want = HEADER + fs.readFileSync(path.join(SRC, f), 'utf8');
  const out = path.join(DST, f);
  const have = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  if (have === want) continue;
  if (check) {
    console.error(`sdk/src/core/${f} is out of date: run npm run sync`);
    stale++;
  } else {
    fs.writeFileSync(out, want);
    console.log(`synced src/core/${f}`);
  }
}
process.exitCode = stale ? 1 : 0;
