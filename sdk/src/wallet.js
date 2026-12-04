import { numberToHex } from 'viem';

// Plain copies only: a chain kept in a Vue/Pinia ref or reactive() is a Proxy, and a wallet that passes requests
// through window.postMessage (MetaMask) refuses it with "[object Object] could not be cloned" (audit 3 Dec 2026).
export function addChainParams(chain, { iconUrls } = {}) {
  const explorer = chain.blockExplorers && chain.blockExplorers.default.url;
  const c = chain.nativeCurrency;
  return {
    chainId: numberToHex(chain.id),
    chainName: String(chain.name),
    nativeCurrency: { name: String(c.name), symbol: String(c.symbol), decimals: Number(c.decimals) },
    rpcUrls: [...chain.rpcUrls.default.http].map(String),
    ...(explorer && explorer.startsWith('https://') ? { blockExplorerUrls: [String(explorer)] } : {}),
    ...(iconUrls && iconUrls.every((u) => u.startsWith('https://')) ? { iconUrls: [...iconUrls].map(String) } : {}),
  };
}

// The wallet's error code; MetaMask Mobile wraps it: { code: -32603, data: { originalError: { code: 4902 } } }.
const codesOf = (e) => (e ? [e.code, e.data && e.data.originalError && e.data.originalError.code].filter((c) => c != null) : []);
const unknownChain = (e) =>
  codesOf(e).includes(4902) || /unrecognized chain|not been added|unknown chain|chain .* not (found|supported)/i.test(String(e && e.message));

// Some wallets (OysBio Wallet since 0.6.1) let only a connected site change the network and answer 4100 otherwise:
// ask to connect, then try once more.
async function connected(provider, call) {
  try {
    return await call();
  } catch (e) {
    if (!codesOf(e).includes(4100)) throw e;
    await provider.request({ method: 'eth_requestAccounts' });
    return call();
  }
}

export async function addOrSwitchChain(provider, chain, opts) {
  const chainId = numberToHex(chain.id);
  try {
    await connected(provider, () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] }));
    return 'switched';
  } catch (e) {
    if (!unknownChain(e)) throw e;
  }
  await connected(provider, () => provider.request({ method: 'wallet_addEthereumChain', params: [addChainParams(chain, opts)] }));
  return 'added';
}

export function watchToken(provider, { address, symbol, decimals, image }) {
  return provider.request({ method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address, symbol, decimals, ...(image ? { image } : {}) } } });
}
