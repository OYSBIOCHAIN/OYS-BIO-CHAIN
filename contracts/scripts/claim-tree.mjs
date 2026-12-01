#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { concat, encodeAbiParameters, formatEther, getAddress, isAddress, keccak256, parseEther } from 'viem';

export class ClaimListError extends Error {}

export const leafOf = (account, amount) =>
  keccak256(keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [getAddress(account), BigInt(amount)])));
const hashPair = (a, b) => (BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a])));

export function buildClaimTree(entries) {
  if (!entries.length) throw new ClaimListError('the claim list is empty');
  const seen = new Set();
  const leaves = entries.map((e, i) => {
    if (!isAddress(String(e.account || ''), { strict: false }) || /^0x0{40}$/i.test(e.account)) throw new ClaimListError(`entry ${i + 1}: "${e.account}" is not an address`);
    const account = getAddress(e.account);
    if (seen.has(account)) throw new ClaimListError(`entry ${i + 1}: ${account} is listed twice`);
    seen.add(account);
    const amount = BigInt(e.amount);
    if (amount <= 0n) throw new ClaimListError(`entry ${i + 1}: amount for ${account} must be positive`);
    return { account, amount, leaf: leafOf(account, amount) };
  }).sort((x, y) => (BigInt(x.leaf) < BigInt(y.leaf) ? -1 : 1));
  const layers = [leaves.map((l) => l.leaf)];
  while (layers.at(-1).length > 1) {
    const cur = layers.at(-1);
    const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? hashPair(cur[i], cur[i + 1]) : cur[i]);
    layers.push(next);
  }
  const proofOf = (index) => {
    const proof = [];
    let i = index;
    for (const layer of layers.slice(0, -1)) {
      const sib = i ^ 1;
      if (sib < layer.length) proof.push(layer[sib]);
      i >>= 1;
    }
    return proof;
  };
  const total = leaves.reduce((s, l) => s + l.amount, 0n);
  const claims = Object.fromEntries(leaves.map((l, i) => [l.account, { amount: l.amount.toString(), proof: proofOf(i) }]));
  return { root: layers.at(-1)[0], total, count: leaves.length, claims };
}

export function verifyClaim(root, account, amount, proof) {
  let h = leafOf(account, amount);
  for (const p of proof) h = hashPair(h, p);
  return h === root;
}

export function readClaimList(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const toWei = (v, where) => {
    const s = String(v).trim().replace(/_/g, '');
    if (!/^\d+(\.\d{1,18})?$/.test(s)) throw new ClaimListError(`${where}: amount "${v}" is not a number of OYS`);
    return parseEther(s);
  };
  if (/\.json$/i.test(file)) {
    return JSON.parse(text).map((r, i) => ({ account: r.address || r.account, amount: toWei(r.amount, `entry ${i + 1}`) }));
  }
  return text.split(/\r?\n/).map((l, i) => [l.trim(), i + 1]).filter(([l]) => l && !l.startsWith('#'))
    .filter(([l], k) => !(k === 0 && !/^0x/i.test(l)))
    .map(([l, n]) => {
      const [account, amount] = l.split(/[,;\t]/).map((s) => s.trim());
      return { account, amount: toWei(amount, `line ${n}`) };
    });
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node contracts/scripts/claim-tree.mjs <list.csv | list.json> [--out claims.json]');
    process.exit(2);
  }
  const i = process.argv.indexOf('--out');
  const t = buildClaimTree(readClaimList(file));
  const out = { root: t.root, total: t.total.toString(), totalOys: formatEther(t.total), count: t.count, leafFormat: 'keccak256(keccak256(abi.encode(address,uint256))), sorted pairs', claims: t.claims };
  if (i > 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify(out, null, 2) + '\n');
  console.log(`root ${t.root}\n${t.count} accounts, ${formatEther(t.total)} OYS${i > 0 ? `\nwritten to ${process.argv[i + 1]}` : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error((e instanceof ClaimListError ? 'REFUSED: ' : '') + e.message);
    process.exit(1);
  }
}
