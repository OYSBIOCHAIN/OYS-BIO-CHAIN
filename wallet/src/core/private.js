// The OysBio private bridge, as the wallet shows it: whether it is open on this network, its fee, and where a transfer
// can go. Two kinds:
//   - between other chains (mainnet, NEAR Intents 1Click, confidential swaps): from Base, Ethereum, Solana, TRON and
//     others to any other of them; it opens on the app's Bridge page;
//   - with a private balance on OysBio Chain (the privacy pool; the testnet with Sepolia, the mainnet once the bridge to
//     Base is live): into OysBio Chain over the OysBio bridge, out to its other chain and beyond it through a router.
// The transfers themselves happen in the OysBio app, so the wallet sends nothing here: it only reads the explorer and
// opens the app.
const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const cache = new Map();
const clean = (s, n = 40) => String(s == null ? '' : s).replace(/[^\w .,()+-]/g, '').slice(0, n);

export async function privateInfo(n, fetchImpl = fetch) {
  const app = (n.dex && n.dex.app) || 'https://app.oys.bio';
  const out = { enabled: false, mode: 'pool', reason: '', feeBps: null, symbol: n.symbol, into: null, to: [], router: null, url: `${app}/private?tab=bridge`, network: n.name, testnet: !!n.testnet };
  const hit = cache.get(n.key);
  if (hit && Date.now() - hit.at < 15000) return hit.info;
  const get = async (p) => {
    const r = await fetchImpl(`${n.explorer}/api${p}`, { signal: AbortSignal.timeout(8000), credentials: 'omit' });
    if (!r.ok) throw new Error(`The explorer answered ${r.status}. Try again in a moment.`);
    return r.json();
  };
  const [p, i, x] = await Promise.all([get('/privacy').catch(() => null), get('/intents').catch(() => null), get('/xchain').catch(() => null)]);
  if (p && p.available && RE_ADDR.test(String(p.pool || ''))) {
    out.enabled = true;
    out.symbol = clean(p.asset && p.asset !== 'native' ? p.assetSymbol : p.symbol || n.symbol, 12) || n.symbol;
    out.feeBps = p.relayer && Number.isInteger(p.relayer.feeBPS) ? p.relayer.feeBPS : null;
    if (p.relayer && !p.relayer.available) out.reason = 'The relayer is resting right now; adding funds still works.';
    if (i && i.enabled && i.bridge && i.bridge.name) {
      out.into = clean(i.bridge.name, 24);
      out.to = [out.into];
      if (i.remote && Array.isArray(i.remote.chains)) {
        for (const c of i.remote.chains.slice(0, 12)) if (c && c.name) out.to.push(clean(c.name, 24));
        out.router = clean(i.remote.router || 'Across', 24);
      }
    }
  } else if (x && x.enabled && Array.isArray(x.assets)) {
    // between other chains: every chain of its assets, once
    out.enabled = true;
    out.mode = 'xchain';
    out.feeBps = Number.isInteger(x.feeBps) ? x.feeBps : null;
    out.router = clean(x.router || 'NEAR Intents', 24);
    out.to = [...new Set(x.assets.slice(0, 40).map((a) => clean(a.chain, 24)).filter(Boolean))];
    out.url = `${app}/bridge`;
  } else {
    out.reason = `The private bridge is not open on ${n.name} yet.`;
  }
  cache.set(n.key, { at: Date.now(), info: out });
  return out;
}
