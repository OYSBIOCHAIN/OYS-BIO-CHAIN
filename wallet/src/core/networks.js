import { defineChain } from 'viem';

// The networks the wallet knows. OysBio Chain (mainnet and testnet) has the OysBio explorer behind it: token list,
// NFTs, history, approvals and OysBio DeFi. The other EVM networks (Ethereum, its L2s and BNB Chain, since 0.5.0 of
// 30 November 2026) are read and used straight through their RPC: the coin, the tokens
// you add, sending, and sites that ask for them. Every RPC can be replaced, and other EVM networks can be added.
// dex: the OysBio DeFi contracts this wallet trusts on each OysBio network (router, factory, WOYS) and the app's address.
// They are fixed here on purpose: the wallet refuses an explorer that names other contracts.
export const NETWORKS = {
  mainnet: {
    key: 'mainnet', id: 69797, name: 'OysBio Chain', short: 'OysBio', symbol: 'OYS', rpc: 'https://rpc.oys.bio', explorer: 'https://explorer.oys.bio', testnet: false, oysbio: true,
    dex: {
      app: 'https://app.oys.bio',
      router: '0xee7d7d1f9e854e1ac15b91ace9d2813668f58a97',
      factory: '0x3ed545a930d65ba843368bbf74c6e39ab4bcdf6d',
      woys: '0x1d67ee9fabd68cc2a9968073f8c2544cde8a3643',
    },
  },
  testnet: {
    key: 'testnet', id: 69798, name: 'OysBio Chain Testnet', short: 'OysBio Testnet', symbol: 'tOYS', rpc: 'https://testnet-rpc.oys.bio', explorer: 'https://explorer-testnet.oys.bio', testnet: true, oysbio: true,
    dex: {
      app: 'https://app.oys.bio/testnet',
      router: '0xe685e20e8565891f4dd34823c32005df10e7b945',
      factory: '0xec114530621ac2028cf0d5037d96303e251b604c',
      woys: '0x8c26420dc686bd3cc5fc721cf681a7d67e61cc68',
    },
  },
  ethereum: { key: 'ethereum', id: 1, name: 'Ethereum', short: 'Ethereum', symbol: 'ETH', rpc: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io', testnet: false },
  base: { key: 'base', id: 8453, name: 'Base', short: 'Base', symbol: 'ETH', rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org', testnet: false },
  arbitrum: { key: 'arbitrum', id: 42161, name: 'Arbitrum One', short: 'Arbitrum', symbol: 'ETH', rpc: 'https://arb1.arbitrum.io/rpc', explorer: 'https://arbiscan.io', testnet: false },
  optimism: { key: 'optimism', id: 10, name: 'OP Mainnet', short: 'Optimism', symbol: 'ETH', rpc: 'https://mainnet.optimism.io', explorer: 'https://optimistic.etherscan.io', testnet: false },
  bsc: { key: 'bsc', id: 56, name: 'BNB Smart Chain', short: 'BNB Chain', symbol: 'BNB', rpc: 'https://bsc-rpc.publicnode.com', explorer: 'https://bscscan.com', testnet: false },
  robinhood: { key: 'robinhood', id: 4663, name: 'Robinhood Chain', short: 'Robinhood', symbol: 'ETH', rpc: 'https://robinhood.drpc.org', explorer: 'https://robinhoodchain.blockscout.com', testnet: false },
};

export const MAX_CUSTOM = 20;
export const customKey = (id) => `custom-${id}`;

/** Every network: the built-in ones, then the added ones; each with its RPC as the user set it. */
export function allNetworks(custom = [], rpcOverrides = {}) {
  return [...Object.values(NETWORKS), ...custom].map((n) => (rpcOverrides[n.key] ? { ...n, rpc: rpcOverrides[n.key], rpcDefault: n.rpc, rpcCustom: true } : n));
}
export const networkByKey = (key, custom = [], rpcOverrides = {}) => allNetworks(custom, rpcOverrides).find((n) => n.key === key) || null;
export const networkById = (id, custom = [], rpcOverrides = {}) => allNetworks(custom, rpcOverrides).find((n) => n.id === Number(id)) || null;
export const chainHex = (n) => '0x' + n.id.toString(16);

/** An RPC address the wallet may use: https, or http to this computer (a local node). */
export function checkRpcUrl(u) {
  let url;
  try { url = new URL(String(u || '').trim()); } catch { throw new Error('Enter the RPC address, starting with https://'); }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error('The RPC address must start with https:// (http only for a node on this computer).');
  if (url.username || url.password) throw new Error('Leave the user name and password out of the RPC address.');
  if (url.href.length > 300) throw new Error('The RPC address is too long.');
  return url.href.replace(/\/$/, '');
}

/** A network the user adds: checked and cleaned. The RPC is asked for its chain id before it is saved. */
export function checkCustomNetwork({ name, rpc, chainId, symbol, explorer }, { fromSite = false } = {}) {
  const id = Number(String(chainId ?? '').trim().startsWith('0x') ? parseInt(String(chainId).trim(), 16) : String(chainId ?? '').trim());
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Enter the chain ID as a whole number, for example 137.');
  if (Object.values(NETWORKS).some((n) => n.id === id)) throw new Error('This network is built into the wallet: change its RPC under Networks instead.');
  const nm = String(name || '').trim().replace(/[<>"'`]/g, '').replace(/\s+/g, ' ');
  if (!nm || nm.length > 32) throw new Error('Enter a network name of up to 32 characters.');
  // Latin letters, digits and a few signs only: a Cyrillic "Е" or a zero-width character could otherwise make a name
  // look exactly like a built-in one (audit 3 Dec 2026)
  if (!/^[A-Za-z0-9 .,()\-_+#&/]+$/.test(nm)) throw new Error('Use Latin letters, digits and spaces in the network name.');
  // a network added by a site or by hand cannot take the name of a built-in one (audit 1 Dec 2026: "Base" on another
  // chain ID would look like Base in the network picker), nor that name with "Mainnet", "Network" or "Chain" added
  // (audit 3 Dec 2026: "Ethereum Mainnet"), nor the OysBio name at all
  const taken = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const bare = (s) => taken(s).replace(/(mainnet|network|chain|one|rpc|official)/g, '');
  if (/oysbio|oysblo|oys810|0ysbio/.test(taken(nm))) throw new Error('Only the networks built into the wallet carry the OysBio name. Choose another name.');
  if (Object.values(NETWORKS).some((n) => [n.name, n.short].some((x) => taken(x) === taken(nm) || (bare(x) && bare(x) === bare(nm))))) throw new Error('This name belongs to a network built into the wallet. Choose another name.');
  // a site may not point the wallet at a node on this computer; the user can, by hand (audit 3 Dec 2026)
  if (fromSite && /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(String(rpc || '').trim())) throw new Error('A site cannot add a network that uses a node on this computer. Add it by hand under Networks if you run that node.');
  const sym = String(symbol || '').trim().toUpperCase();
  if (!/^[A-Z0-9.]{1,8}$/.test(sym)) throw new Error('Enter the coin symbol: up to 8 letters or digits, for example POL.');
  let exp = '';
  if (String(explorer || '').trim()) {
    let u;
    try { u = new URL(String(explorer).trim()); } catch { throw new Error('The explorer address must start with https://'); }
    if (u.protocol !== 'https:') throw new Error('The explorer address must start with https://');
    exp = u.href.replace(/\/$/, '');
  }
  return { key: customKey(id), id, name: nm, short: nm.length > 14 ? `${nm.slice(0, 13)}…` : nm, symbol: sym, rpc: checkRpcUrl(rpc), explorer: exp, testnet: false, custom: true };
}

export const chainOf = (n) =>
  defineChain({
    id: n.id, name: n.name, nativeCurrency: { name: n.symbol, symbol: n.symbol, decimals: 18 },
    rpcUrls: { default: { http: [n.rpc] } }, ...(n.explorer ? { blockExplorers: { default: { name: 'Explorer', url: n.explorer } } } : {}), testnet: !!n.testnet,
  });
