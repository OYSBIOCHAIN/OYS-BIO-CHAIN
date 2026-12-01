const ITERATIONS = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const toB64 = (u8) => {
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s);
};
export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}
const importRaw = (raw) => crypto.subtle.importKey('raw', fromB64(raw), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);

async function sealWith(key, salt, iterations, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(data))));
  return { v: 1, kdf: 'pbkdf2-sha256', iterations, salt, iv: toB64(iv), ct: toB64(ct) };
}

export async function createBox(password, data) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt, ITERATIONS);
  const box = await sealWith(key, toB64(salt), ITERATIONS, data);
  return { box, keyRaw: toB64(new Uint8Array(await crypto.subtle.exportKey('raw', key))) };
}

export async function openBox(password, box) {
  if (!box || box.v !== 1 || box.kdf !== 'pbkdf2-sha256') throw new Error('Unknown vault format.');
  const key = await deriveKey(password, fromB64(box.salt), box.iterations);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
  } catch {
    throw new Error('Wrong password.');
  }
  return { data: JSON.parse(dec.decode(plain)), keyRaw: toB64(new Uint8Array(await crypto.subtle.exportKey('raw', key))) };
}

export async function resealBox(keyRaw, box, data) {
  return sealWith(await importRaw(keyRaw), box.salt, box.iterations, data);
}
