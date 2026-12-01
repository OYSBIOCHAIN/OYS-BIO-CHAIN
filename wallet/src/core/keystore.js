// Ethereum keystore files (Web3 Secret Storage, version 3): the encrypted JSON file that geth, MetaMask, MyEtherWallet
// and most wallets export for one private key. decryptKeystore() returns the key; the file and its password are never
// stored. Only the standard settings are accepted (aes-128-ctr; scrypt or pbkdf2 with HMAC-SHA256), with limits on the
// work factors so that a crafted file cannot freeze the wallet.
import { scryptAsync } from '@noble/hashes/scrypt';
import { pbkdf2Async } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha2';
import { keccak_256 } from '@noble/hashes/sha3';
import { ctr } from '@noble/ciphers/aes';
import { privateKeyToAccount } from 'viem/accounts';

export const MAX_KEYSTORE_BYTES = 64 * 1024;
const MAX_SCRYPT_MEMORY = 2 ** 29; // 128 * N * r bytes: 512 MiB (geth's standard file needs 256 MiB)
const MAX_PBKDF2_ROUNDS = 10_000_000;

const bytes = (value, what, length) => {
  const h = String(value ?? '').replace(/^0x/i, '');
  if (!h || !/^[0-9a-fA-F]+$/.test(h) || h.length % 2 || (length && h.length !== length * 2)) throw new Error(`The ${what} in this file is not valid.`);
  return Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));
};
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const int = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)) ? Number(v) : NaN);

export function parseKeystore(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Choose a keystore file (JSON) or paste its text.');
  if (text.length > MAX_KEYSTORE_BYTES) throw new Error('This file is too large to be a keystore file.');
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('This is not a JSON file.');
  }
  const c = j && (j.crypto || j.Crypto);
  if (!c || int(j.version) !== 3) throw new Error('This is not an Ethereum keystore file (version 3).');
  if (String(c.cipher).toLowerCase() !== 'aes-128-ctr') throw new Error(`The cipher ${String(c.cipher)} is not supported (aes-128-ctr only).`);
  const kdf = String(c.kdf).toLowerCase();
  const p = c.kdfparams || {};
  if (int(p.dklen) !== 32) throw new Error('The key length in this file is not supported.');
  let params;
  if (kdf === 'scrypt') {
    const [N, r, q] = [int(p.n), int(p.r), int(p.p)];
    if (!Number.isSafeInteger(N) || N < 2 || (N & (N - 1)) !== 0 || ![r, q].every((x) => Number.isInteger(x) && x >= 1 && x <= 16) || 128 * N * r > MAX_SCRYPT_MEMORY) {
      throw new Error('The scrypt settings in this file are not supported.');
    }
    params = { N, r, p: q };
  } else if (kdf === 'pbkdf2') {
    const rounds = int(p.c);
    if (String(p.prf).toLowerCase() !== 'hmac-sha256' || !Number.isInteger(rounds) || rounds < 1 || rounds > MAX_PBKDF2_ROUNDS) throw new Error('The pbkdf2 settings in this file are not supported.');
    params = { c: rounds };
  } else {
    throw new Error(`The key derivation ${String(c.kdf)} is not supported (scrypt or pbkdf2).`);
  }
  let address = null;
  if (j.address != null) {
    address = '0x' + String(j.address).replace(/^0x/i, '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error('The address in this file is not valid.');
  }
  return {
    kdf, params, address,
    salt: bytes(p.salt, 'salt'),
    iv: bytes(c.cipherparams && c.cipherparams.iv, 'iv', 16),
    ciphertext: bytes(c.ciphertext, 'encrypted key', 32),
    mac: bytes(c.mac, 'checksum (mac)', 32),
  };
}

export async function decryptKeystore(text, password) {
  const k = parseKeystore(text);
  const pw = new TextEncoder().encode(String(password ?? ''));
  const dk = k.kdf === 'scrypt'
    ? await scryptAsync(pw, k.salt, { ...k.params, dkLen: 32, maxmem: MAX_SCRYPT_MEMORY + 1024 * 1024 })
    : await pbkdf2Async(sha256, pw, k.salt, { c: k.params.c, dkLen: 32 });
  const mac = keccak_256(Uint8Array.from([...dk.slice(16, 32), ...k.ciphertext]));
  if (hex(mac) !== hex(k.mac)) throw new Error('Wrong password for this keystore file.');
  const key = `0x${hex(ctr(dk.slice(0, 16), k.iv).decrypt(k.ciphertext))}`;
  const { address } = privateKeyToAccount(key);
  if (k.address && k.address !== address.toLowerCase()) throw new Error('The key in this file does not belong to the address written in it.');
  return { key, address };
}
