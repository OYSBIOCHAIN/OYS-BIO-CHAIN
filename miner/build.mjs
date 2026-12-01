// Bundles the command-line miner into one file for download from the website:
// website/public/miner/oysbio-miner.mjs (+ .sha256). Uses the esbuild that ships with the explorer's Vite.
//   node miner/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'explorer', 'web', 'package.json'));
const esbuild = require('esbuild');
const OUT = path.join(ROOT, 'website', 'public', 'miner', 'oysbio-miner.mjs');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
await esbuild.build({
  entryPoints: [path.join(ROOT, 'miner', 'oysbio-miner.mjs')],
  bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: OUT, legalComments: 'inline',
  banner: { js: '// OysBio miner — https://oys.bio/miner/ — MIT. Bundled from miner/oysbio-miner.mjs and explorer/web/src/lib/mining-core.js.' },
});
let src = fs.readFileSync(OUT, 'utf8');
if (src.startsWith('#!')) src = src.slice(src.indexOf('\n') + 1);
src = '#!/usr/bin/env node\n' + src.replace(/^#!.*\n/m, '');
fs.writeFileSync(OUT, src);
const sha = crypto.createHash('sha256').update(fs.readFileSync(OUT)).digest('hex');
fs.writeFileSync(OUT + '.sha256', `${sha}  oysbio-miner.mjs\n`);
console.log(`${path.relative(ROOT, OUT)}: ${fs.statSync(OUT).size} bytes, sha256 ${sha}`);
