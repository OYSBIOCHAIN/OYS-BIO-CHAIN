import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, defineChain, http, keccak256, concat, bytesToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MAINNET_CHAIN_ID = 69797;

export function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => {
    const i = a.indexOf(`--${k}`);
    return i < 0 ? d : a[i + 1] && !a[i + 1].startsWith('--') ? a[i + 1] : true;
  };
  return { get, has: (k) => a.includes(`--${k}`) };
}

export function network(name, rpcOverride) {
  if (!/^[a-z0-9-]+$/.test(name || '')) throw new Error(`Unknown network "${name}"`);
  const file = path.join(ROOT, 'chain', name, 'network.json');
  if (!fs.existsSync(file)) throw new Error(`chain/${name}/network.json not found`);
  const n = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  const rpc = rpcOverride || `http://127.0.0.1:${n.ports.http}`;
  const chain = defineChain({
    id: n.chainId, name: n.name, nativeCurrency: { name: n.symbol, symbol: n.symbol, decimals: 18 },
    rpcUrls: { default: { http: [rpc] } }, testnet: !!n.testnet,
  });
  return { name, file, info: n, rpc, chain, pub: createPublicClient({ chain, transport: http(rpc), pollingInterval: 500 }) };
}

export function decryptKeystore(json, password) {
  const k = JSON.parse(json);
  const c = k.crypto || k.Crypto;
  const salt = Buffer.from(c.kdfparams.salt, 'hex');
  let dk;
  if (c.kdf === 'scrypt') {
    const { n, r, p, dklen } = c.kdfparams;
    dk = crypto.scryptSync(Buffer.from(password, 'utf8'), salt, dklen, { N: n, r, p, maxmem: 512 * 1024 * 1024 });
  } else if (c.kdf === 'pbkdf2') {
    dk = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, c.kdfparams.c, c.kdfparams.dklen, 'sha256');
  } else throw new Error(`Unsupported kdf ${c.kdf}`);
  const ct = Buffer.from(c.ciphertext, 'hex');
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  if (mac !== c.mac.toLowerCase()) throw new Error('Wrong keystore password');
  const d = crypto.createDecipheriv('aes-128-ctr', dk.subarray(0, 16), Buffer.from(c.cipherparams.iv, 'hex'));
  return '0x' + Buffer.concat([d.update(ct), d.final()]).toString('hex');
}

export function loadAccount(dir, address) {
  const files = fs.readdirSync(dir).filter((f) => f.startsWith('UTC--'));
  const file = address ? files.find((f) => f.toLowerCase().endsWith(address.toLowerCase().replace(/^0x/, ''))) : files[0];
  if (!file) throw new Error(`No keystore${address ? ' for ' + address : ''} in ${dir}`);
  const pw = fs.readFileSync(path.join(dir, 'password.txt'), 'utf8').trim();
  return privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(dir, file), 'utf8'), pw));
}

export function wallet(net, account) {
  return createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });
}

export function registryFile(net) {
  return path.join(ROOT, 'chain', net.name, 'contracts.json');
}
export function readRegistry(net) {
  const f = registryFile(net);
  if (!fs.existsSync(f)) return { network: net.name, chainId: net.info.chainId, contracts: {} };
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
export function writeRegistry(net, reg) {
  const f = registryFile(net);
  reg.updated = new Date().toISOString();
  fs.writeFileSync(f + '.tmp', JSON.stringify(reg, null, 2) + '\n');
  fs.renameSync(f + '.tmp', f);
}

export function artifact(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts', 'artifacts', `${name}.json`), 'utf8'));
}

export function guardMainnet(net, a) {
  if (net.info.chainId !== MAINNET_CHAIN_ID && !(net.info.testnet === false && net.name === 'mainnet')) return;
  const ref = a.get('mainnet-approval');
  if (!ref || ref === true || process.env.OYSBIO_MAINNET_DEPLOY !== 'yes') {
    throw new Error(
      'Refusing to touch OysBio Mainnet. A Mainnet deployment needs written approval from the OysBio management and ' +
        'an independent security review. Run again with --mainnet-approval "<approval reference>" and OYSBIO_MAINNET_DEPLOY=yes.',
    );
  }
}
