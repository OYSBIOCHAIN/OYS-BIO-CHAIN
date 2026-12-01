import { generateMnemonic, english, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

export const newMnemonic = () => generateMnemonic(english);

export function cleanMnemonic(text) {
  const m = String(text || '').trim().toLowerCase().split(/\s+/).join(' ');
  if (!validateMnemonic(m, wordlist)) throw new Error('That is not a valid recovery phrase (12 or 24 English words).');
  return m;
}

export function cleanKey(text) {
  const k = String(text || '').trim();
  const hex = k.startsWith('0x') ? k : '0x' + k;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new Error('A private key is 64 hexadecimal characters.');
  privateKeyToAccount(hex);
  return hex.toLowerCase();
}

// A vault holds one or more wallets: the first recovery phrase (vault.mnemonic, wallet 0), further recovery phrases in
// vault.phrases (wallet id 1, 2, ...), and imported private keys. An HD account names its wallet in `phrase`
// (absent for wallet 0, so vaults written before several wallets existed keep working unchanged).
// A vault can also start from a private key alone (vault.mnemonic null): the first recovery phrase added later becomes
// wallet 0, "Wallet 1".
export const newVault = (mnemonic) => ({ mnemonic, phrases: [], accounts: [{ type: 'hd', index: 0, name: 'Account 1' }] });
export const newKeyVault = (key) => ({ mnemonic: null, phrases: [], accounts: [{ type: 'key', key, name: 'Imported 1' }] });

const phraseOf = (vault, id) => {
  if (!id) {
    if (!vault.mnemonic) throw new Error('No such wallet.');
    return vault.mnemonic;
  }
  const p = (vault.phrases || []).find((x) => x.id === id);
  if (!p) throw new Error('No such wallet.');
  return p.mnemonic;
};

export function signerOf(vault, i) {
  const a = vault.accounts[i];
  if (!a) throw new Error('No such account.');
  return a.type === 'hd' ? mnemonicToAccount(phraseOf(vault, a.phrase), { addressIndex: a.index }) : privateKeyToAccount(a.key);
}

export const walletsOf = (vault) => [...(vault.mnemonic ? [{ id: 0, name: 'Wallet 1' }] : []), ...(vault.phrases || []).map((p) => ({ id: p.id, name: p.name }))];

export const publicAccounts = (vault) => vault.accounts.map((a, i) => ({ name: a.name, type: a.type, wallet: a.type === 'hd' ? a.phrase || 0 : null, address: signerOf(vault, i).address }));

export function addHdAccount(vault, wallet = 0) {
  phraseOf(vault, wallet);
  const next = Math.max(-1, ...vault.accounts.filter((a) => a.type === 'hd' && (a.phrase || 0) === wallet).map((a) => a.index)) + 1;
  vault.accounts.push({ type: 'hd', index: next, name: `Account ${vault.accounts.length + 1}`, ...(wallet ? { phrase: wallet } : {}) });
  const address = signerOf(vault, vault.accounts.length - 1).address;
  if (publicAccounts(vault).slice(0, -1).some((a) => a.address === address)) {
    vault.accounts.pop();
    throw new Error('This account is already in the wallet.');
  }
  return vault.accounts.length - 1;
}

// Another wallet: a new or imported recovery phrase with its own first account. Returns the index of that account.
export function addPhrase(vault, mnemonic) {
  if ([vault.mnemonic, ...(vault.phrases || []).map((p) => p.mnemonic)].includes(mnemonic)) throw new Error('This recovery phrase is already in the wallet.');
  vault.phrases = vault.phrases || [];
  if (!vault.mnemonic) {
    // a vault that started from a private key: this phrase becomes Wallet 1
    vault.mnemonic = mnemonic;
    try {
      return addHdAccount(vault, 0);
    } catch (e) {
      vault.mnemonic = null;
      throw e;
    }
  }
  const id = Math.max(0, ...vault.phrases.map((p) => p.id)) + 1;
  vault.phrases.push({ id, mnemonic, name: `Wallet ${id + 1}` });
  try {
    return addHdAccount(vault, id);
  } catch (e) {
    vault.phrases.pop();
    throw e;
  }
}

export function addKeyAccount(vault, key) {
  const address = privateKeyToAccount(key).address;
  if (publicAccounts(vault).some((a) => a.address === address)) throw new Error('This account is already in the wallet.');
  vault.accounts.push({ type: 'key', key, name: `Imported ${vault.accounts.filter((a) => a.type === 'key').length + 1}` });
  return vault.accounts.length - 1;
}
