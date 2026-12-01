// OysBio DeFi inside the wallet: swap the coin and tokens through the OysBio DEX router.
// What the wallet trusts: only the router, factory and WOYS addresses built into networks.js. The explorer supplies
// the list of tokens to choose from and is checked against those addresses; every amount comes from the router on
// the chain (getAmountsOut), and the minimum received is derived from that on-chain quote. Routes are a pool of the
// two tokens or two pools through WOYS. A token is approved for the exact amount of the swap, never more.
import { createPublicClient, http, encodeFunctionData, getAddress, isAddress, parseUnits, erc20Abi } from 'viem';
import { chainOf } from './networks.js';
import { ROUTER_ABI, WOYS_ABI, withSlippage } from './swap-core.js';

export const NATIVE = 'native';
const reader = (n) => createPublicClient({ chain: chainOf(n), transport: http(n.rpc) });
const lc = (a) => String(a || '').toLowerCase();
const cache = new Map();
export const SWAP_GAS = { approve: 90_000n, wrap: 70_000n, base: 110_000n, hop: 140_000n };
export const MAX_IMPACT = 0.15;

// The DEX as the explorer describes it, refused unless it names the built-in contracts.
export async function dexInfo(n, fetchImpl = fetch) {
  if (!n.oysbio) return { enabled: false, reason: 'Swap works on OysBio Chain only. Switch the network at the top to OysBio.' };
  if (!n.dex || !n.dex.router) return { enabled: false, reason: `OysBio DeFi is not open on ${n.name} yet.` };
  const hit = cache.get(n.key);
  if (hit && Date.now() - hit.at < 15000) return hit.info;
  const r = await fetchImpl(`${n.explorer}/api/swap`, { signal: AbortSignal.timeout(8000), credentials: 'omit' });
  if (!r.ok) throw new Error(`The explorer answered ${r.status}. Try again in a moment.`);
  const j = await r.json();
  if (!j.enabled) return { enabled: false, reason: `OysBio DeFi is not open on ${n.name} yet.` };
  for (const k of ['router', 'factory', 'woys']) {
    if (lc(j[k]) !== lc(n.dex[k])) throw new Error('The explorer reports other DEX contracts than the ones built into this wallet. Nothing was sent; update the wallet or try later.');
  }
  const tokens = (Array.isArray(j.tokens) ? j.tokens : [])
    .filter((t) => t && (t.native || isAddress(String(t.address || ''))))
    .slice(0, 200)
    .map((t) => ({
      address: t.native ? NATIVE : getAddress(t.address), symbol: String(t.symbol || '?').slice(0, 16), name: String(t.name || '').slice(0, 48),
      decimals: Number(t.decimals) >= 0 && Number(t.decimals) <= 36 ? Number(t.decimals) : 18, listed: !!(t.listed || t.native), wrapped: !!t.wrapped,
      logo: typeof t.logo === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(t.logo) ? t.logo : null,
    }));
  const info = { enabled: true, name: String(j.name || 'OysBio DeFi'), tokens, protocolFee: j.protocolFee === 'on' ? 'on' : 'off', app: n.dex.app };
  cache.set(n.key, { at: Date.now(), info });
  return info;
}

// decimals and symbol from the chain itself (the explorer's list is only used to choose)
async function tokenFacts(n, a) {
  if (a === NATIVE) return { symbol: n.symbol, decimals: 18 };
  const c = reader(n);
  const [symbol, decimals] = await Promise.all([
    c.readContract({ address: a, abi: erc20Abi, functionName: 'symbol' }),
    c.readContract({ address: a, abi: erc20Abi, functionName: 'decimals' }),
  ]);
  if (Number(decimals) > 36) throw new Error('This token reports an impossible number of decimals.');
  return { symbol: String(symbol).slice(0, 16), decimals: Number(decimals) };
}

function side(v) {
  if (!v || v === NATIVE) return NATIVE;
  if (!isAddress(String(v))) throw new Error('Unknown token.');
  return getAddress(v);
}

// The best of: the pool of the two tokens, or two pools through WOYS; amounts from the router on the chain.
export async function quoteSwap(n, from, { fromToken, toToken, amount, slippageBps = 50 }) {
  const info = await dexInfo(n);
  if (!info.enabled) throw new Error(info.reason);
  const A = side(fromToken);
  const B = side(toToken);
  if (A === B) throw new Error('Choose two different tokens.');
  const bps = Math.round(Number(slippageBps));
  if (!(bps >= 1 && bps <= 5000)) throw new Error('Slippage must be between 0.01% and 50%.');
  const [fa, fb] = await Promise.all([tokenFacts(n, A), tokenFacts(n, B)]);
  const text = String(amount ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('Enter the amount as a number, for example 1.5');
  const amountIn = parseUnits(text, fa.decimals);
  if (amountIn <= 0n) throw new Error('Enter an amount above zero.');
  const W = getAddress(n.dex.woys);
  const R = getAddress(n.dex.router);
  const a = A === NATIVE ? W : A;
  const b = B === NATIVE ? W : B;
  const base = { from: A, to: B, amountIn: amountIn.toString(), fromSymbol: fa.symbol, toSymbol: fb.symbol, fromDecimals: fa.decimals, toDecimals: fb.decimals, slippageBps: bps };
  const listed = (x) => x === NATIVE || x === W || info.tokens.some((t) => t.address !== NATIVE && lc(t.address) === lc(x) && t.listed);
  const warnings = [A, B].filter((x) => !listed(x)).map((x) => (x === A ? fa.symbol : fb.symbol));
  if (a === b) {
    // the coin and WOYS: wrap or unwrap one to one
    return { ...base, kind: A === NATIVE ? 'wrap' : 'unwrap', path: [W], amountOut: amountIn.toString(), minOut: amountIn.toString(), impact: 0, hops: 0, needsApproval: false, warnings };
  }
  const c = reader(n);
  const paths = [[a, b]];
  if (a !== W && b !== W) paths.push([a, W, b]);
  let best = null;
  for (const path of paths) {
    try {
      const out = await c.readContract({ address: R, abi: ROUTER_ABI, functionName: 'getAmountsOut', args: [amountIn, path] });
      const last = out[out.length - 1];
      if (last > 0n && (!best || last > best.out)) best = { path, out: last };
    } catch {
      // no such pool, or not enough in it
    }
  }
  if (!best) throw new Error(`No pool for ${fa.symbol} and ${fb.symbol} yet.`);
  // price impact: the same route for a thousandth of the amount, scaled up, against the real output
  let impact = 0;
  const small = amountIn / 1000n;
  if (small > 0n) {
    const s = await c.readContract({ address: R, abi: ROUTER_ABI, functionName: 'getAmountsOut', args: [small, best.path] }).catch(() => null);
    if (s) {
      const ideal = Number(s[s.length - 1]) * 1000;
      impact = ideal > 0 ? Math.max(0, 1 - Number(best.out) / ideal) : 0;
    }
  }
  const needsApproval = A !== NATIVE && (await c.readContract({ address: A, abi: erc20Abi, functionName: 'allowance', args: [getAddress(from), R] })) < amountIn;
  return {
    ...base, kind: 'swap', path: best.path, amountOut: best.out.toString(), minOut: withSlippage(best.out, bps).toString(), impact, hops: best.path.length - 1,
    needsApproval, warnings, protocolFee: info.protocolFee,
  };
}

// The transactions for a quote: an exact approval when needed, then the swap (or the wrap/unwrap).
export function swapTxs(n, from, q, deadline) {
  const R = getAddress(n.dex.router);
  const W = getAddress(n.dex.woys);
  if (q.kind === 'wrap') return [{ to: W, value: BigInt(q.amountIn), data: encodeFunctionData({ abi: WOYS_ABI, functionName: 'deposit' }), gas: SWAP_GAS.wrap }];
  if (q.kind === 'unwrap') return [{ to: W, value: 0n, data: encodeFunctionData({ abi: WOYS_ABI, functionName: 'withdraw', args: [BigInt(q.amountIn)] }), gas: SWAP_GAS.wrap }];
  const me = getAddress(from);
  const amountIn = BigInt(q.amountIn);
  const minOut = BigInt(q.minOut);
  const path = q.path.map((x) => getAddress(x));
  const out = [];
  if (q.needsApproval) out.push({ to: getAddress(q.from), value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [R, amountIn] }), gas: SWAP_GAS.approve, approval: true });
  const gas = SWAP_GAS.base + SWAP_GAS.hop * BigInt(path.length - 1);
  let data;
  let value = 0n;
  if (q.from === NATIVE) {
    data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'swapExactETHForTokens', args: [minOut, path, me, deadline] });
    value = amountIn;
  } else if (q.to === NATIVE) {
    data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'swapExactTokensForETH', args: [amountIn, minOut, path, me, deadline] });
  } else {
    data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'swapExactTokensForTokens', args: [amountIn, minOut, path, me, deadline] });
  }
  out.push({ to: R, value, data, gas });
  return out;
}
