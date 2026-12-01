// The bridge between other chains, inside the wallet (since 0.6.0, 30 November 2026), so that a user does not have to
// open a website for it. The same checked code as the app's Bridge page (smart-bridge.js, xchain-client.js and pins.js
// are copies of the app's files):
//   - Bridge: Relay, Across, deBridge and NEAR Intents compared by what arrives, the cost and the time; the user picks.
//   - Private: NEAR Intents' confidential swap.
// The wallet signs and sends on the origin chain itself (Base, Ethereum, Arbitrum, BNB Chain, Robinhood Chain): one
// transaction to the router's pinned contract (a token first gets an approval of exactly the amount), or, for NEAR
// Intents, a payment of exactly the amount to the deposit address whose quote it checked against NEAR Intents' own
// signature. Nothing is held by OysBio; OysBio's 2% goes to the OysBio vault through each router's own fee field.
import { encodeFunctionData, parseAbi } from 'viem';
import { loadXchain, estimateX, requestXQuote, xStatus, xchainPinMismatch, verifyXQuote, XTERMINAL } from './xchain-client.js';
import { standardPins, routersFor, QUOTE, fromNear, rank, routeStatus, trackUrl, addressHex, ROUTER_NAMES, S_TERMINAL } from './smart-bridge.js';
import { PINS } from './pins.js';

export const BRIDGE_CHAIN = 69797;
export { ROUTER_NAMES };
const TRANSFER = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);
const lc = (a) => String(a || '').toLowerCase();
const clean = (s, n = 32) => String(s == null ? '' : s).replace(/[^\w .,()+·-]/g, '').slice(0, n);

/** What the bridge offers now: the assets (each with the EVM chain and token the wallet pays, when it can), the routers. */
export async function bridgeInfo() {
  const x = await loadXchain();
  const bad = xchainPinMismatch(x, BRIDGE_CHAIN);
  if (bad) return { enabled: false, reason: x && x.enabled === false ? 'The bridge between chains is not open right now.' : `The bridge answered with something this wallet does not know (${bad}). Update the wallet.` };
  const sp = standardPins(BRIDGE_CHAIN);
  const pinsX = PINS[BRIDGE_CHAIN].xchain;
  const assets = x.assets.map((a) => {
    const s = sp.assets[a.id] || {};
    return { id: a.id, chain: clean(a.chain, 24), symbol: clean(a.symbol, 12), decimals: a.decimals, evm: !!a.evm, chainId: s.chainId || null, token: s.chainId ? (pinsX.tokens || {})[a.id] || null : null, addressHint: clean(a.addressHint, 24) };
  });
  const routers = (x.standard && Array.isArray(x.standard.routers) ? x.standard.routers : []).filter((r) => ROUTER_NAMES[r]);
  return { enabled: true, assets, routers, feeBps: x.feeBps, maxLossBps: sp.maxLossBps, privateOn: true };
}

const asset = (info, id) => (info.assets || []).find((a) => a.id === id) || null;

/** The routes for an amount: every router that carries the pair (Bridge), or NEAR Intents' confidential swap (Private). */
export async function bridgeRoutes({ mode, from, to, amount, routers }) {
  const sp = standardPins(BRIDGE_CHAIN);
  if (mode === 'private') {
    const e = await estimateX(from, to, amount, true);
    const r = { ...fromNear(e), private: true, lossBps: e.lossBps, tooCostly: !!e.tooLow };
    return rank([r], sp.maxLossBps).map((x) => ({ ...x, tooCostly: x.tooCostly || !!e.tooLow }));
  }
  const list = routersFor(sp, from, to, routers);
  const got = await Promise.all(list.map((r) => (r === 'near'
    ? estimateX(from, to, amount, false).then(fromNear)
    : QUOTE[r]({ sp, from, to, amount })
  ).catch((e) => ({ router: r, error: String((e && e.message) || e).slice(0, 160) }))));
  return rank(got, sp.maxLossBps);
}

/** Is `a` an address on the chain of the asset `t`? */
export function fitsAsset(a, t) {
  if (!t) return false;
  if (t.evm) return /^0x[0-9a-fA-F]{40}$/.test(a);
  if (t.id === 'doge') return /^D[1-9A-HJ-NP-Za-km-z]{33}$/.test(a);
  if (t.id === 'tron-usdt') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) && (addressHex(a) || '').length === 40;
  // Solana: a key of 32 bytes
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) && (addressHex(a) || '').length === 64;
}

/**
 * A firm quote for this wallet, checked, as a plan the wallet can sign:
 *   { kind: 'router', chainId, approve: { token, spender, amount } | null, tx: { to, data, value }, track, ... }
 *   { kind: 'deposit', chainId, tx: { to, data, value }, depositAddress, endsAt, ... }   (NEAR Intents)
 */
export async function bridgePrepare({ info, mode, router, from, to, amount, sender, recipient, estimates = [] }) {
  const f = asset(info, from);
  const t = asset(info, to);
  if (!f || !t || from === to) throw new Error('Choose two different assets.');
  if (!f.evm || !f.chainId) throw new Error(`This wallet pays from EVM chains only; ${f.chain} is not one.`);
  if (!/^\d+$/.test(String(amount)) || BigInt(amount) <= 0n) throw new Error('Enter an amount.');
  if (!fitsAsset(recipient, t)) throw new Error(`This is not an address on ${t.chain}${t.addressHint ? ` (${t.addressHint})` : ''}.`);
  const sp = standardPins(BRIDGE_CHAIN);
  const base = { mode, router, from, to, amount: String(amount), recipient, sender: lc(sender), chainId: f.chainId, fromSymbol: f.symbol, toSymbol: t.symbol, fromChain: f.chain, toChain: t.chain, fromDecimals: f.decimals, toDecimals: t.decimals };
  if (mode === 'private' || router === 'near') {
    const want = { from, to, amount: String(amount), recipient, refundTo: sender, private: mode === 'private' };
    const q = await requestXQuote(want);
    // the quote as NEAR Intents signed it (its key is built in), not as the server describes it
    const v = verifyXQuote(q.signed, BRIDGE_CHAIN, want);
    const tx = f.token
      ? { to: f.token, data: encodeFunctionData({ abi: TRANSFER, functionName: 'transfer', args: [v.depositAddress, BigInt(amount)] }), value: '0' }
      : { to: v.depositAddress, data: '0x', value: String(amount) };
    return { ...base, router: 'near', kind: 'deposit', depositAddress: v.depositAddress, endsAt: v.endsAt, amountOut: v.amountOut, minOut: v.minAmountOut, lossBps: v.lossBps, costPct: v.lossBps / 10000, timeSec: q.timeEstimate || null, approve: null, tx };
  }
  if (!QUOTE[router]) throw new Error('Choose a route.');
  const r = await QUOTE[router]({ sp, from, to, amount: String(amount), sender, recipient });
  const [checked] = rank([r, ...estimates.filter((y) => y && y.router !== router && !y.error).map((y) => ({ ...y }))], sp.maxLossBps).filter((y) => y === r);
  if (checked.tooCostly) throw new Error(`This route now costs more than ${sp.maxLossBps / 100}% of the amount. Choose another route or send more.`);
  const before = estimates.find((y) => y && y.router === router && !y.error);
  if (before && BigInt(r.amountOut) * 100n < BigInt(before.amountOut) * 98n) throw new Error(`The price moved: ${ROUTER_NAMES[router]} now delivers less than shown. Compare the routes again.`);
  return { ...base, kind: 'router', amountOut: r.amountOut, minOut: r.minOut, timeSec: r.timeSec, totalUsd: checked.totalUsd, costPct: checked.costPct, extraNative: r.extraNative, approve: r.plan.approve, tx: r.plan.tx, track: r.track };
}

/** Where a transfer stands: { state: 'run' | 'done' | 'refunded' | 'failed', label, outTx }. */
export async function bridgeStatus(job) {
  if (job.router === 'near') {
    const s = await xStatus(job.depositAddress);
    const st = String(s.status || '');
    const label = { PENDING_DEPOSIT: 'Waiting for the payment', KNOWN_DEPOSIT_TX: 'Payment seen', PROCESSING: 'On its way', INCOMPLETE_DEPOSIT: 'Less than the amount arrived', SUCCESS: 'Delivered', REFUNDED: 'Refunded', FAILED: 'Failed' }[st] || st;
    return { state: st === 'SUCCESS' ? 'done' : st === 'REFUNDED' ? 'refunded' : st === 'FAILED' ? 'failed' : 'run', label, outTx: (s.destinationTxs || [])[0] || null };
  }
  return routeStatus(job, standardPins(BRIDGE_CHAIN));
}
export const bridgeTrackUrl = (job) => (job.router === 'near' ? null : trackUrl(job));
export const BRIDGE_TERMINAL = S_TERMINAL;
export { XTERMINAL };
