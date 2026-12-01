'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const [dir, outFile] = process.argv.slice(2);
if (!dir || !outFile) {
  console.error('Usage: node make-tar.cjs <folder> <output.tar.gz>');
  process.exit(2);
}
const base = path.resolve(dir);
const top = path.basename(base);
const blocks = [];
const mtime = Math.floor(Date.now() / 1000);

function octal(n, len) {
  return n.toString(8).padStart(len - 1, '0') + '\0';
}
function header(name, size, mode, type) {
  const h = Buffer.alloc(512, 0);
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf('/', 155);
    prefix = name.slice(0, cut);
    name = name.slice(cut + 1);
    if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error('Path too long: ' + name);
  }
  h.write(name, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100);
  h.write(octal(0, 8), 108);
  h.write(octal(0, 8), 116);
  h.write(octal(size, 12), 124);
  h.write(octal(mtime, 12), 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  h.write('root', 265);
  h.write('root', 297);
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(octal(sum, 7) + ' ', 148);
  return h;
}
function walk(abs, rel) {
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    blocks.push(header(rel + '/', 0, 0o755, '5'));
    for (const e of fs.readdirSync(abs).sort()) walk(path.join(abs, e), rel + '/' + e);
    return;
  }
  const data = fs.readFileSync(abs);
  const exec = /\/bin\//.test(rel) || rel.endsWith('.sh');
  blocks.push(header(rel, data.length, exec ? 0o755 : 0o644, '0'));
  blocks.push(data);
  const pad = (512 - (data.length % 512)) % 512;
  if (pad) blocks.push(Buffer.alloc(pad, 0));
}
walk(base, top);
blocks.push(Buffer.alloc(1024, 0));
fs.writeFileSync(outFile, zlib.gzipSync(Buffer.concat(blocks), { level: 9 }));
console.log('Wrote ' + outFile);
