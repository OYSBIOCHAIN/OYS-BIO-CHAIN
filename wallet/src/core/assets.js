import { createPublicClient, http, erc20Abi, erc721Abi, encodeFunctionData, decodeFunctionData, getAddress, isAddress, maxUint256, parseAbi, parseAbiItem } from 'viem';
import { chainOf } from './networks.js';

const reader = (n) => createPublicClient({ chain: chainOf(n), transport: http(n.rpc) });
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
export const erc1155Abi = parseAbi([
  'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function uri(uint256 id) view returns (string)',
]);
const IPFS_GATEWAY = 'https://ipfs.io/ipfs/';
const MAX_INLINE = 200000;

async function api(n, path) {
  const r = await fetch(`${n.explorer}/api${path}`, { signal: AbortSignal.timeout(8000), credentials: 'omit' });
  if (!r.ok) throw new Error(`The explorer answered ${r.status}.`);
  return r.json();
}

export async function tokenInfo(n, address) {
  if (!isAddress(String(address || ''))) throw new Error('Enter a valid 0x token address.');
  const token = getAddress(address);
  const c = reader(n);
  try {
    const [symbol, decimals, name] = await Promise.all([
      c.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }),
      c.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }),
      c.readContract({ address: token, abi: erc20Abi, functionName: 'name' }).catch(() => ''),
    ]);
    if (typeof symbol !== 'string' || !symbol || decimals > 36) throw new Error('bad');
    return { address: token, symbol: symbol.slice(0, 16), name: String(name || symbol).slice(0, 48), decimals: Number(decimals) };
  } catch {
    throw new Error(`No ERC-20 token at this address on ${n.name}.`);
  }
}

export async function portfolio(n, address, custom = []) {
  const c = reader(n);
  // the OysBio explorer lists what an address holds; on other networks only the tokens the user added are read
  const [balance, info] = await Promise.all([c.getBalance({ address }), n.oysbio ? api(n, `/address/${address}?tab=transfers`).catch(() => null) : null]);
  const byAddr = new Map();
  for (const h of (info && info.holdings) || []) {
    if (h.kind === 'ERC-20') byAddr.set(h.token.toLowerCase(), { address: getAddress(h.token), symbol: h.symbol || '?', name: h.name || h.symbol || 'Token', decimals: h.decimals ?? 18, balance: h.balance, custom: false, logo: inlineImage(h.logo, 16001) });
  }
  for (const t of custom) if (!byAddr.has(t.address.toLowerCase())) byAddr.set(t.address.toLowerCase(), { ...t, balance: '0', custom: true });
  const tokens = [...byAddr.values()].slice(0, 40);
  await Promise.all(tokens.map(async (t) => {
    try {
      t.balance = (await c.readContract({ address: t.address, abi: erc20Abi, functionName: 'balanceOf', args: [address] })).toString();
    } catch {
      t.stale = true;
    }
  }));

  const collections = ((info && info.holdings) || []).filter((h) => h.kind !== 'ERC-20');
  const nfts = [];
  if (collections.length) {
    const rows = [...((info && info.transfers) || [])];
    const pages = Math.min(4, Math.ceil(((info.counts && info.counts.transfers) || 0) / (info.pageSize || 25)));
    for (let p = 2; p <= pages; p++) {
      const more = await api(n, `/address/${address}?tab=transfers&page=${p}`).catch(() => null);
      if (more) rows.push(...more.transfers);
    }
    const net = new Map();
    for (const r of rows) {
      if (r.kind === 'ERC-20' || r.tokenId == null) continue;
      const k = `${r.token.toLowerCase()}:${r.tokenId}`;
      const amount = BigInt(r.kind === 'ERC-1155' ? r.value || '1' : '1');
      const cur = net.get(k) || { token: getAddress(r.token), tokenId: r.tokenId, kind: r.kind, name: r.name || 'Collection', symbol: r.symbol || '', amount: 0n };
      if (same(r.to, address)) cur.amount += amount;
      if (same(r.from, address)) cur.amount -= amount;
      net.set(k, cur);
    }
    const held = [...net.values()].filter((x) => x.amount > 0n).slice(0, 60);
    await Promise.all(held.map(async (x) => {
      try {
        if (x.kind === 'ERC-721') x.owned = same(await c.readContract({ address: x.token, abi: erc721Abi, functionName: 'ownerOf', args: [BigInt(x.tokenId)] }), address);
        else {
          const onchain = await c.readContract({ address: x.token, abi: erc1155Abi, functionName: 'balanceOf', args: [address, BigInt(x.tokenId)] });
          x.amount = onchain;
          x.owned = onchain > 0n;
        }
      } catch {
        x.owned = true;
      }
    }));
    for (const x of held) if (x.owned !== false) nfts.push({ token: x.token, tokenId: x.tokenId, kind: x.kind, name: x.name, symbol: x.symbol, amount: x.amount.toString() });
  }
  return { balance: balance.toString(), tokens, nfts, explorerOk: !!info || !n.oysbio, indexed: !!n.oysbio };
}

export async function activity(n, address) {
  const [a, b] = await Promise.all([api(n, `/address/${address}?tab=txs`), api(n, `/address/${address}?tab=transfers`).catch(() => null)]);
  const rows = [];
  for (const t of a.txs || []) rows.push({ kind: 'tx', hash: t.hash, at: t.timestamp * 1000, from: t.from, to: t.to || t.contract, value: t.value, ok: t.status === 1, method: t.methodName || (t.method && t.method !== '0x' ? 'Contract call' : null), created: !t.to });
  for (const t of (b && b.transfers) || []) rows.push({ kind: 'token', hash: t.tx, at: t.timestamp * 1000, from: t.from, to: t.to, value: t.value, symbol: t.symbol || '?', decimals: t.decimals ?? 18, tokenId: t.tokenId, nft: t.kind !== 'ERC-20', name: t.name, ok: true });
  rows.sort((x, y) => y.at - x.at);
  return rows.slice(0, 40);
}

const EV_APPROVAL = parseAbiItem('event Approval(address indexed owner, address indexed spender, uint256 value)');
const EV_APPROVAL_ALL = parseAbiItem('event ApprovalForAll(address indexed owner, address indexed operator, bool approved)');

export async function approvals(n, owner, remembered = []) {
  const c = reader(n);
  const pairs = new Map();
  const add = (kind, token, spender) => {
    if (!isAddress(String(token || '')) || !isAddress(String(spender || ''))) return;
    pairs.set(`${kind}:${token.toLowerCase()}:${spender.toLowerCase()}`, { kind, token: getAddress(token), spender: getAddress(spender) });
  };
  for (const r of remembered) add(r.kind, r.token, r.spender);
  let scanned = false;
  let source = 'wallet';
  // other networks: no explorer here, and a search of the whole chain through a public RPC is not possible; only the
  // permissions given through this wallet are checked
  if (!n.oysbio) {
    // (falls through to the checks below with scanned = false)
  } else try {
    const r = await api(n, `/address/${getAddress(owner)}/approvals`);
    for (const x of (r && r.approvals) || []) if (x.kind === 'token' || x.kind === 'all') add(x.kind, x.token, x.spender);
    scanned = !!(r && r.complete);
    source = 'explorer';
  } catch {
    try {
      const [a, b] = await Promise.all([
        c.getLogs({ event: EV_APPROVAL, args: { owner }, fromBlock: 0n, toBlock: 'latest', strict: true }),
        c.getLogs({ event: EV_APPROVAL_ALL, args: { owner }, fromBlock: 0n, toBlock: 'latest', strict: true }),
      ]);
      for (const l of a) add('token', l.address, l.args.spender);
      for (const l of b) add('all', l.address, l.args.operator);
      scanned = true;
      source = 'rpc';
    } catch {
      scanned = false;
    }
  }
  const out = [];
  await Promise.all([...pairs.values()].slice(0, 60).map(async (p) => {
    try {
      if (p.kind === 'all') {
        if (await c.readContract({ address: p.token, abi: erc721Abi, functionName: 'isApprovedForAll', args: [owner, p.spender] })) {
          const name = await c.readContract({ address: p.token, abi: erc721Abi, functionName: 'name' }).catch(() => 'NFT collection');
          out.push({ ...p, name: String(name).slice(0, 48) });
        }
      } else {
        const allowance = await c.readContract({ address: p.token, abi: erc20Abi, functionName: 'allowance', args: [owner, p.spender] });
        if (allowance > 0n) {
          const t = await tokenInfo(n, p.token);
          out.push({ ...p, symbol: t.symbol, name: t.name, decimals: t.decimals, allowance: allowance.toString(), unlimited: allowance >= maxUint256 / 2n });
        }
      }
    } catch {
      return;
    }
  }));
  out.sort((x, y) => (x.symbol || x.name).localeCompare(y.symbol || y.name));
  return { list: out, scanned, source };
}

export const revokeCall = (p) =>
  p.kind === 'all'
    ? { to: getAddress(p.token), data: encodeFunctionData({ abi: erc721Abi, functionName: 'setApprovalForAll', args: [getAddress(p.spender), false] }), value: 0n }
    : { to: getAddress(p.token), data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [getAddress(p.spender), 0n] }), value: 0n };

export const erc20Transfer = (token, to, units) => ({ to: getAddress(token), data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(to), units] }), value: 0n });
export const nftTransfer = (token, from, to, tokenId) => ({ to: getAddress(token), data: encodeFunctionData({ abi: erc721Abi, functionName: 'safeTransferFrom', args: [getAddress(from), getAddress(to), BigInt(tokenId)] }), value: 0n });
export const erc1155Transfer = (token, from, to, tokenId, amount) => ({ to: getAddress(token), data: encodeFunctionData({ abi: erc1155Abi, functionName: 'safeTransferFrom', args: [getAddress(from), getAddress(to), BigInt(tokenId), BigInt(amount), '0x'] }), value: 0n });

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[.*\])$/i;
export function linkUrl(u) {
  const s = String(u || '').trim();
  if (/^ipfs:\/\//i.test(s)) {
    const p = s.replace(/^ipfs:\/\/(ipfs\/)?/i, '');
    return /^[A-Za-z0-9._~\-/?=&%]{1,300}$/.test(p) ? IPFS_GATEWAY + p : null;
  }
  try {
    const url = new URL(s);
    if (url.protocol !== 'https:' || url.username || url.password || PRIVATE_HOST.test(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}
export function inlineImage(u, max = MAX_INLINE) {
  const s = String(u || '').trim();
  return s.length < max && /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/i.test(s) ? s : null;
}
const MAX_PROXIED = 1.5e6;
export function inlineJson(u) {
  const s = String(u || '').trim();
  if (s.length > MAX_INLINE) return null;
  try {
    if (/^data:application\/json;base64,/i.test(s)) return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.slice(s.indexOf(',') + 1)), (ch) => ch.charCodeAt(0))));
    if (/^data:application\/json(;charset=utf-8)?,/i.test(s)) return JSON.parse(decodeURIComponent(s.slice(s.indexOf(',') + 1)));
  } catch {
    return null;
  }
  return null;
}
export async function nftMedia(n, nft) {
  const c = reader(n);
  const id = BigInt(nft.tokenId);
  let uri;
  if (nft.kind === 'ERC-1155') uri = String(await c.readContract({ address: getAddress(nft.token), abi: erc1155Abi, functionName: 'uri', args: [id] })).replace(/\{id\}/gi, id.toString(16).padStart(64, '0'));
  else uri = String(await c.readContract({ address: getAddress(nft.token), abi: erc721Abi, functionName: 'tokenURI', args: [id] }));
  const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, max) || null : null);
  const meta = inlineJson(uri);
  if (meta && typeof meta === 'object') {
    const raw = meta.image || meta.image_url || meta.image_data;
    const local = { image: inlineImage(raw), imageUrl: inlineImage(raw) ? null : linkUrl(raw), name: text(meta.name, 80), description: text(meta.description, 280), metadataUrl: null, via: 'chain' };
    if (local.image || !local.imageUrl) return local;
    return { ...local, ...(await viaExplorer(n, nft, text)), name: local.name, description: local.description };
  }
  return { image: null, metadataUrl: linkUrl(uri), ...(await viaExplorer(n, nft, text)) };
}

// Metadata or a picture stored outside the chain: the OysBio explorer fetches it (with its own
// protection against private addresses and oversized files) and returns the picture as a data URI.
// The wallet itself still never contacts the host named by the NFT contract.
async function viaExplorer(n, nft, text) {
  try {
    const r = await api(n, `/nft/${getAddress(nft.token)}/${BigInt(nft.tokenId).toString()}`);
    const out = { via: 'explorer' };
    const image = inlineImage(r.image, MAX_PROXIED);
    if (image) out.image = image;
    if (text(r.name, 80)) out.name = text(r.name, 80);
    if (text(r.description, 280)) out.description = text(r.description, 280);
    if (linkUrl(r.imageUrl)) out.imageUrl = linkUrl(r.imageUrl);
    if (linkUrl(r.metadataUrl)) out.metadataUrl = linkUrl(r.metadataUrl);
    if (!image && r.error) out.problem = text(r.error, 160);
    return out;
  } catch {
    return {};
  }
}

export async function describeCall(n, tx) {
  if (!tx || !tx.to || !tx.data || tx.data.length < 10) return null;
  let d;
  try {
    d = decodeFunctionData({ abi: erc20Abi, data: tx.data });
  } catch {
    try {
      d = decodeFunctionData({ abi: erc721Abi, data: tx.data });
    } catch {
      return null;
    }
  }
  if (d.functionName === 'setApprovalForAll') return { action: 'approveAll', operator: d.args[0], approved: d.args[1], contract: tx.to };
  if (!['transfer', 'approve', 'transferFrom'].includes(d.functionName)) return null;
  const token = await tokenInfo(n, tx.to).catch(() => null);
  if (!token) return null;
  if (d.functionName === 'approve') return { action: 'approve', token, spender: d.args[0], amount: d.args[1].toString(), unlimited: d.args[1] >= maxUint256 / 2n };
  if (d.functionName === 'transfer') return { action: 'transfer', token, to: d.args[0], amount: d.args[1].toString() };
  return { action: 'transfer', token, from: d.args[0], to: d.args[1], amount: d.args[2].toString() };
}
