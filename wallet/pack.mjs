import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, 'dist');
const version = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version;
const kind = process.argv[2];
const OUT = kind === 'store'
  ? path.join(HERE, 'release', `oysbio-wallet-${version}-store.zip`)
  : kind === 'site'
    // the download package goes to the website when the wallet sits in the full OysBio tree, else next to the store one
    ? fs.existsSync(path.join(HERE, '..', 'website', 'public', 'wallet')) ? path.join(HERE, '..', 'website', 'public', 'wallet', `oysbio-wallet-${version}.zip`) : path.join(HERE, 'release', `oysbio-wallet-${version}.zip`)
    : null;
if (!OUT) {
  console.error('Usage: node pack.mjs store|site   (build first: store = npm run build:store, site = npm run build)');
  process.exit(2);
}
const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
if (manifest.version !== version) throw new Error(`dist is version ${manifest.version}, package.json says ${version}: build again`);
const built = JSON.parse(fs.readFileSync(path.join(HERE, '.build.json'), 'utf8'));
if (built.version !== version) throw new Error(`the last build was version ${built.version}: build again`);
if (kind === 'store' && !built.store) throw new Error('dist is the normal build: run npm run build:store first');
if (kind === 'site' && built.store) throw new Error('dist is the store build: run npm run build first');

const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push(path.relative(DIST, p).split(path.sep).join('/'));
  }
};
walk(DIST);

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const locals = [];
const central = [];
let offset = 0;
for (const name of files) {
  const data = fs.readFileSync(path.join(DIST, name));
  const crc = zlib.crc32(data) >>> 0;
  const comp = zlib.deflateRawSync(data, { level: 9 });
  const nameBuf = Buffer.from(name, 'utf8');
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0x0800, 6);
  lh.writeUInt16LE(8, 8);
  lh.writeUInt16LE(DOS_TIME, 10);
  lh.writeUInt16LE(DOS_DATE, 12);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(comp.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  lh.writeUInt16LE(0, 28);
  locals.push(lh, nameBuf, comp);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(0x0314, 4);
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0x0800, 8);
  ch.writeUInt16LE(8, 10);
  ch.writeUInt16LE(DOS_TIME, 12);
  ch.writeUInt16LE(DOS_DATE, 14);
  ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(comp.length, 20);
  ch.writeUInt32LE(data.length, 24);
  ch.writeUInt16LE(nameBuf.length, 28);
  ch.writeUInt16LE(0, 30);
  ch.writeUInt16LE(0, 32);
  ch.writeUInt16LE(0, 34);
  ch.writeUInt16LE(0, 36);
  ch.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  ch.writeUInt32LE(offset, 42);
  central.push(ch, nameBuf);
  offset += lh.length + nameBuf.length + comp.length;
}
const cd = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cd.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);
const zip = Buffer.concat([...locals, cd, end]);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, zip);
console.log(`${path.relative(path.join(HERE, '..'), OUT)}: ${files.length} files, ${(zip.length / 1024).toFixed(0)} KB, sha256 ${crypto.createHash('sha256').update(zip).digest('hex')}`);
