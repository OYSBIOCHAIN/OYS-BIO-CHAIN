// A keystore file (JSON, version 3) built the way geth writes one, from a fresh random key on every run, so that no
// key file is kept in the repository. It uses Node's own scrypt and AES, not the wallet's code, so the tests still
// compare two separate implementations.
//   kind 'light'    = geth --lightkdf (scrypt N 4096, p 6)
//   kind 'standard' = geth default    (scrypt N 262144, p 1)
import crypto from 'node:crypto';
import { keccak256 } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

//   kind 'pbkdf2'   = PBKDF2-HMAC-SHA256, 262144 rounds (the other KDF of the Web3 Secret Storage definition)
export function makeKeystore(password, { kind = 'light', key = generatePrivateKey() } = {}) {
  const dklen = 32;
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  let dk, kdf, kdfparams;
  if (kind === 'pbkdf2') {
    const c = 262144;
    dk = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, c, dklen, 'sha256');
    kdf = 'pbkdf2';
    kdfparams = { c, dklen, prf: 'hmac-sha256', salt: salt.toString('hex') };
  } else {
    const [n, p] = kind === 'standard' ? [262144, 1] : [4096, 6];
    const r = 8;
    dk = crypto.scryptSync(Buffer.from(password, 'utf8'), salt, dklen, { N: n, r, p, maxmem: 512 * 1024 * 1024 });
    kdf = 'scrypt';
    kdfparams = { dklen, n, p, r, salt: salt.toString('hex') };
  }
  const cipher = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(key.slice(2), 'hex')), cipher.final()]);
  const mac = keccak256(Buffer.concat([dk.subarray(16, 32), ct])).slice(2);
  const { address } = privateKeyToAccount(key);
  const file = {
    address: address.slice(2).toLowerCase(),
    crypto: { cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') }, kdf, kdfparams, mac },
    id: crypto.randomUUID(),
    version: 3,
  };
  return { address, key, json: JSON.stringify(file) };
}
