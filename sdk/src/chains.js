import { defineChain } from 'viem';

// One public RPC endpoint per network (the same list the explorers publish in /api/stats as publicRpcUrls).
export const NETWORKS = {
  mainnet: {
    id: 69797, name: 'OysBio Chain', symbol: 'OYS', currencyName: 'OysBio', testnet: false,
    rpcUrl: 'https://rpc.oys.bio', rpcUrls: ['https://rpc.oys.bio'], wsUrl: 'wss://rpc.oys.bio/ws',
    explorerUrl: 'https://explorer.oys.bio', explorerPath: '',
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', blockCreated: 192873 },
  },
  testnet: {
    id: 69798, name: 'OysBio Chain Testnet', symbol: 'tOYS', currencyName: 'OysBio Test', testnet: true,
    rpcUrl: 'https://testnet-rpc.oys.bio', rpcUrls: ['https://testnet-rpc.oys.bio'], wsUrl: 'wss://testnet-rpc.oys.bio/ws',
    explorerUrl: 'https://explorer-testnet.oys.bio', explorerPath: '/testnet',
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', blockCreated: 298343 },
  },
};

export const BLOCK_TIME_SECONDS = 3;
// The default compile target. Since the A3 upgrade (mainnet block 57,000, testnet block 147,100) the chain also runs
// PUSH0, MCOPY and TLOAD/TSTORE, so "shanghai" and "cancun" builds deploy too, as long as they use nothing else from
// those forks (no blobs, no EIP-3860 initcode rules, no EIP-6780 SELFDESTRUCT).
export const EVM_VERSION = 'paris';
export const EVM_VERSIONS = ['paris', 'shanghai', 'cancun'];

export function networkOf(chainOrName) {
  if (typeof chainOrName === 'string') {
    const n = Object.hasOwn(NETWORKS, chainOrName) ? NETWORKS[chainOrName] : null;
    if (!n) throw new Error(`Unknown OysBio network "${chainOrName}" (mainnet or testnet)`);
    return { key: chainOrName, ...n };
  }
  const id = Number(chainOrName && (chainOrName.id ?? chainOrName));
  const key = Object.keys(NETWORKS).find((k) => NETWORKS[k].id === id);
  if (!key) throw new Error(`Chain ${id} is not an OysBio network`);
  return { key, ...NETWORKS[key] };
}

const trim = (u) => String(u).replace(/\/+$/, '');

// The explorer for a network. A URL given in opts is the root of an explorer you run (one explorer serves the mainnet
// at / and the testnet at /testnet); the testnet path is added unless the URL already ends with it or is the public
// testnet explorer itself. opts.explorerPath overrides that ('' to use the URL as it is).
function explorerOf(n, opts) {
  if (!opts.explorerUrl) return n.explorerUrl;
  const root = trim(opts.explorerUrl);
  if (opts.explorerPath != null) return root + opts.explorerPath;
  if (!n.explorerPath || root.endsWith(n.explorerPath) || root === n.explorerUrl) return root;
  return root + n.explorerPath;
}

export function oysbioChain(network, opts = {}) {
  const n = networkOf(network);
  const explorer = explorerOf(n, opts);
  return defineChain({
    id: n.id,
    name: n.name,
    nativeCurrency: { name: n.currencyName, symbol: n.symbol, decimals: 18 },
    rpcUrls: { default: { http: opts.rpcUrl ? [opts.rpcUrl] : n.rpcUrls, ...(opts.wsUrl || !opts.rpcUrl ? { webSocket: [opts.wsUrl || n.wsUrl] } : {}) } },
    blockExplorers: { default: { name: n.testnet ? 'OysBio Testnet Explorer' : 'OysBio Explorer', url: explorer, apiUrl: `${explorer}/api` } },
    // Multicall3 at its canonical address (deployed 3 December 2026 with the same code as on Ethereum): viem's
    // client.multicall() and batched reads work without extra settings.
    contracts: { multicall3: { ...n.multicall3 } },
    testnet: n.testnet,
  });
}

export const oysbio = oysbioChain('mainnet');
export const oysbioTestnet = oysbioChain('testnet');
