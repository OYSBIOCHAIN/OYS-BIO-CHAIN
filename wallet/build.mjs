import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, 'src');
const OUT = path.join(HERE, 'dist');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'icons'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'fonts'), { recursive: true });

const STORE = process.argv.includes('--store');
const common = { bundle: true, minify: true, target: 'chrome111', legalComments: 'none', logLevel: 'warning', define: { __OYS_SOON__: STORE ? 'false' : 'true' } };
await build({ ...common, entryPoints: [path.join(SRC, 'background.js'), path.join(SRC, 'popup.js')], outdir: OUT, format: 'esm' });
await build({ ...common, entryPoints: [path.join(SRC, 'content.js'), path.join(SRC, 'inpage.js')], outdir: OUT, format: 'iife' });
for (const f of ['manifest.json', 'popup.html', 'popup.css']) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
for (const f of fs.readdirSync(path.join(SRC, 'icons'))) fs.copyFileSync(path.join(SRC, 'icons', f), path.join(OUT, 'icons', f));

for (const f of fs.readdirSync(path.join(SRC, 'fonts'))) fs.copyFileSync(path.join(SRC, 'fonts', f), path.join(OUT, 'fonts', f));

fs.writeFileSync(path.join(HERE, '.build.json'), JSON.stringify({ store: STORE, version: JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8')).version, at: new Date().toISOString() }) + '\n');
const size = (f) => `${f} ${(fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0)} KB`;
console.log(`wallet/dist: ${['background.js', 'popup.js', 'content.js', 'inpage.js'].map(size).join(', ')}`);
