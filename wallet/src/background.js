import { createPublicClient, createWalletClient, http, formatEther, parseEther, parseUnits, isAddress, getAddress, isHex, hexToBigInt, hexToString, stringToHex, encodeFunctionData, erc20Abi } from 'viem';
import { createBox, openBox, resealBox } from './core/vault.js';
import { newMnemonic, cleanMnemonic, cleanKey, newVault, newKeyVault, signerOf, publicAccounts, walletsOf, addHdAccount, addPhrase, addKeyAccount } from './core/accounts.js';
import { decryptKeystore } from './core/keystore.js';
import { NETWORKS, networkById, networkByKey, allNetworks, chainHex, chainOf, checkCustomNetwork, checkRpcUrl, MAX_CUSTOM } from './core/networks.js';
import { tokenInfo, portfolio, activity, erc20Transfer, nftTransfer, erc1155Transfer, erc1155Abi, nftMedia, describeCall, approvals, revokeCall } from './core/assets.js';
import { dexInfo, quoteSwap, swapTxs, MAX_IMPACT } from './core/dex.js';
import { privateInfo } from './core/private.js';
import { bridgeInfo, bridgeRoutes, bridgePrepare, bridgeStatus, bridgeTrackUrl, BRIDGE_TERMINAL } from './core/bridge.js';
import { api as mainnetApi } from './core/api.js';
import MARKET from './core/market-assets.json';

const L = chrome.storage.local;
const S = chrome.storage.session;
const AUTO_LOCK_DEFAULT = 15;
const AUTO_LOCK_CHOICES = [1, 5, 15, 30, 60, 240];
const priceCache = { at: 0, body: null };
const MAX_PENDING_PER_SITE = 3;
const MAX_ACTIVITY = 50;

const rpcError = (code, message) => ({ error: { code, message } });
const E = {
  rejected: () => rpcError(4001, 'You rejected the request in OysBio Wallet.'),
  unauthorized: () => rpcError(4100, 'This site is not connected to OysBio Wallet. Call eth_requestAccounts first.'),
  unsupported: (m) => rpcError(4200, `OysBio Wallet does not support ${m}.`),
  chain: () => rpcError(4902, 'Unrecognized chain. Add it first (wallet_addEthereumChain), or add it in OysBio Wallet under Settings, Networks.'),
  params: (m) => rpcError(-32602, m),
  internal: (m) => rpcError(-32603, m),
  busy: () => rpcError(-32002, 'A request from this site is already waiting in OysBio Wallet.'),
};

async function local() {
  const d = await L.get(['box', 'network', 'selected', 'sites', 'activity', 'tokens', 'autoLock', 'approvals', 'customNetworks', 'rpcOverrides', 'fiat']);
  const customNetworks = Array.isArray(d.customNetworks) ? d.customNetworks : [];
  const rpcOverrides = d.rpcOverrides && typeof d.rpcOverrides === 'object' ? d.rpcOverrides : {};
  return {
    autoLock: AUTO_LOCK_CHOICES.includes(d.autoLock) ? d.autoLock : AUTO_LOCK_DEFAULT, approvals: d.approvals || {}, tokens: d.tokens || {}, box: d.box || null,
    fiat: MARKET.fiats.some((f) => f.code === d.fiat) ? d.fiat : 'usd',
    network: networkByKey(d.network, customNetworks, rpcOverrides) ? d.network : 'mainnet', selected: d.selected || 0, sites: d.sites || {}, activity: d.activity || [], customNetworks, rpcOverrides,
  };
}
async function session() {
  const d = await S.get(['vault', 'keyRaw', 'pending', 'touched', 'windowId']);
  return { vault: d.vault || null, keyRaw: d.keyRaw || null, pending: d.pending || {}, touched: d.touched || 0, windowId: d.windowId || null };
}
const touch = () => S.set({ touched: Date.now() });
// the network in use, with the RPC the user set for it
const netOf = (l) => networkByKey(l.network, l.customNetworks, l.rpcOverrides) || NETWORKS.mainnet;
const net = async () => netOf(await local());
const reader = (n) => createPublicClient({ chain: chainOf(n), transport: http(n.rpc) });
// the bridge between chains: what it offers, kept for a minute
let bridgeCache = { info: null, at: 0 };

// Past the auto-lock time the vault is locked here, when it would be used, whether or not the alarm ran.
const idleTooLong = (l, s) => !!s.vault && Date.now() - (s.touched || 0) > l.autoLock * 60000;
async function lockIfIdle() {
  const [l, s] = await Promise.all([local(), session()]);
  if (idleTooLong(l, s)) await lock();
}

async function current() {
  const [l, s] = await Promise.all([local(), session()]);
  if (idleTooLong(l, s)) {
    await lock();
    return { l, s: { ...s, vault: null, keyRaw: null }, account: null, address: null };
  }
  if (!s.vault) return { l, s, account: null, address: null };
  const i = Math.min(l.selected, s.vault.accounts.length - 1);
  const account = signerOf(s.vault, i);
  return { l, s, account, address: account.address, index: i };
}

async function broadcast(event, data) {
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'oys-event', event, data }).catch(() => {});
}

async function lock() {
  await S.remove(['vault', 'keyRaw']);
  await broadcast('accountsChanged', null);
}

async function saveVault(vault) {
  const [l, s] = await Promise.all([local(), session()]);
  await L.set({ box: await resealBox(s.keyRaw, l.box, vault) });
  await S.set({ vault });
}

async function viewState() {
  const [l, s] = await Promise.all([local(), session()]);
  const n = netOf(l);
  return {
    hasWallet: !!l.box, unlocked: !!s.vault, network: n, networks: allNetworks(l.customNetworks, l.rpcOverrides),
    autoLock: l.autoLock, autoLockChoices: AUTO_LOCK_CHOICES, version: chrome.runtime.getManifest().version, fiat: l.fiat,
    locksAt: s.vault ? s.touched + l.autoLock * 60000 : null,
    accounts: s.vault ? publicAccounts(s.vault) : [], wallets: s.vault ? walletsOf(s.vault) : [], selected: s.vault ? Math.min(l.selected, s.vault.accounts.length - 1) : 0,
    sites: Object.keys(l.sites), activity: l.activity.filter((a) => a.network === l.network),
    pending: Object.entries(s.pending).map(([id, p]) => ({ id, kind: p.kind, origin: p.origin, payload: p.payload, at: p.at })),
  };
}

async function recordActivity(entry) {
  const l = await local();
  await L.set({ activity: [entry, ...l.activity].slice(0, MAX_ACTIVITY) });
}

// An RPC must answer, and with the chain id of the network it is set for, before the wallet uses it.
async function checkRpcChain(url, id) {
  let got;
  try {
    got = await createPublicClient({ transport: http(url, { timeout: 8000, retryCount: 0 }) }).getChainId();
  } catch {
    throw new Error('This RPC does not answer. Check the address, or try another RPC.');
  }
  if (got !== id) throw new Error(`This RPC serves chain ${got}, not ${id}.`);
}

const GAS_MARGIN_PERCENT = 30n;
async function gasFor(n, from, tx) {
  if (tx.gas) return tx.gas;
  const est = await reader(n).estimateGas({ account: from, to: tx.to, value: tx.value, data: tx.data });
  return tx.data && tx.data !== '0x' ? est + (est * GAS_MARGIN_PERCENT) / 100n : est;
}

// The network the user reviewed in the popup. A connected site may switch the wallet's network at any moment
// (wallet_switchEthereumChain), so a transfer reviewed on one network could otherwise be signed on another: 0.5 BNB
// reviewed, 0.5 ETH sent (audit 3 Dec 2026, the popup's own actions; OYS-217 was the same for site requests).
function reviewedNet(l, args, required) {
  const n = netOf(l);
  const want = args && typeof args.network === 'string' ? args.network : '';
  if (!want && required) throw new Error('Review again: this screen did not say which network it was for. Nothing was sent.');
  if (want && want !== n.key) throw new Error(`The wallet switched to ${n.name} while you were reviewing. Nothing was sent. Review again on ${n.name}.`);
  return n;
}

async function sendFrom(account, n, txIn) {
  const { approval, ...tx } = txIn;
  const w = createWalletClient({ account, chain: chainOf(n), transport: http(n.rpc) });
  const hash = await w.sendTransaction({ ...tx, gas: await gasFor(n, account.address, tx) });
  await recordActivity({ hash, network: n.key, from: account.address, to: tx.to || null, value: (tx.value || 0n).toString(), at: Date.now(), data: !!(tx.data && tx.data !== '0x') });
  return hash;
}

async function feeQuote(n, tx, from) {
  const c = reader(n);
  const [gas, fees, balance] = await Promise.all([
    gasFor(n, from, tx),
    c.estimateFeesPerGas(),
    c.getBalance({ address: from }),
  ]);
  const maxFee = gas * (fees.maxFeePerGas || fees.gasPrice || 0n);
  return { gas: gas.toString(), maxFee: formatEther(maxFee), balance: formatEther(balance), enough: balance >= maxFee + (tx.value || 0n) };
}

async function buildSend(n, from, { to, amount, token, nft, tokenId, kind }) {
  if (!isAddress(String(to || ''))) throw new Error('Enter a valid 0x address.');
  if (nft) {
    if (!isAddress(String(nft)) || !/^\d+$/.test(String(tokenId))) throw new Error('Unknown NFT.');
    if (kind === 'ERC-1155') {
      const count = String(amount ?? '').trim();
      if (!/^\d{1,30}$/.test(count) || BigInt(count) <= 0n) throw new Error('Enter how many to send: a whole number above zero.');
      const held = await reader(n).readContract({ address: getAddress(nft), abi: erc1155Abi, functionName: 'balanceOf', args: [getAddress(from), BigInt(tokenId)] });
      if (BigInt(count) > held) throw new Error(`You hold ${held} of this item.`);
      return erc1155Transfer(nft, from, to, tokenId, count);
    }
    return nftTransfer(nft, from, to, tokenId);
  }
  if (!/^\d+(\.\d+)?$/.test(String(amount || '').trim())) throw new Error('Enter the amount as a number, for example 1.5');
  if (token) {
    const t = await tokenInfo(n, token);
    const units = parseUnits(String(amount).trim(), t.decimals);
    if (units <= 0n) throw new Error('Enter an amount above zero.');
    return erc20Transfer(t.address, to, units);
  }
  const value = parseEther(String(amount).trim());
  if (value <= 0n) throw new Error('Enter an amount above zero.');
  return { to: getAddress(to), value };
}

function dappTx(t, from) {
  if (!t || typeof t !== 'object') throw new Error('Missing transaction.');
  if (t.from && String(t.from).toLowerCase() !== from.toLowerCase()) throw new Error('The transaction is from an account that is not selected in OysBio Wallet.');
  if (t.to != null && !isAddress(t.to)) throw new Error('Invalid recipient address.');
  const data = t.data || t.input;
  if (data != null && !isHex(data)) throw new Error('Invalid transaction data.');
  const big = (v, name) => {
    if (v == null) return undefined;
    if (!isHex(v)) throw new Error(`Invalid ${name}.`);
    return hexToBigInt(v);
  };
  const tx = { to: t.to ? getAddress(t.to) : undefined, data: data || undefined, value: big(t.value, 'value') || 0n };
  const gas = big(t.gas ?? t.gasLimit, 'gas');
  if (gas) tx.gas = gas;
  return tx;
}

const mediaCache = new Map();
const uiActions = {
  async state() {
    return viewState();
  },
  // the first wallet: a new recovery phrase, an existing one, a private key, or a keystore file (JSON) with its password
  async create({ password, mnemonic, key, json, filePassword }) {
    if ((await local()).box) throw new Error('A wallet already exists in this browser.');
    if (typeof password !== 'string' || password.length < 8) throw new Error('Use a password of at least 8 characters.');
    let vault;
    let phrase = null;
    if (json) vault = newKeyVault(cleanKey((await decryptKeystore(json, filePassword)).key));
    else if (key) vault = newKeyVault(cleanKey(key));
    else {
      phrase = mnemonic ? cleanMnemonic(mnemonic) : newMnemonic();
      vault = newVault(phrase);
    }
    if ((await local()).box) throw new Error('A wallet already exists in this browser.');
    const { box, keyRaw } = await createBox(password, vault);
    await L.set({ box, selected: 0, sites: {}, activity: [] });
    await S.set({ vault, keyRaw, touched: Date.now() });
    return { mnemonic: mnemonic || key || json ? null : phrase };
  },
  async unlock({ password }) {
    const l = await local();
    if (!l.box) throw new Error('No wallet yet.');
    const { data, keyRaw } = await openBox(String(password || ''), l.box);
    await S.set({ vault: data, keyRaw, touched: Date.now() });
    await broadcast('accountsChanged', null);
    return {};
  },
  async lock() {
    await lock();
    return {};
  },
  async reveal({ password }) {
    const { data } = await openBox(String(password || ''), (await local()).box);
    return { mnemonic: data.mnemonic, phrases: (data.phrases || []).map((p) => ({ name: p.name, mnemonic: p.mnemonic })) };
  },
  async addAccount({ wallet } = {}) {
    const s = await session();
    if (!s.vault) throw new Error('Unlock the wallet first.');
    const i = addHdAccount(s.vault, Number(wallet) || 0);
    await saveVault(s.vault);
    await L.set({ selected: i });
    await broadcast('accountsChanged', null);
    return {};
  },
  // another wallet: a new recovery phrase (returned once so that it can be written down) or an imported one
  async addWallet({ mnemonic } = {}) {
    const s = await session();
    if (!s.vault) throw new Error('Unlock the wallet first.');
    const phrase = mnemonic ? cleanMnemonic(mnemonic) : newMnemonic();
    const i = addPhrase(s.vault, phrase);
    await saveVault(s.vault);
    await L.set({ selected: i });
    await broadcast('accountsChanged', null);
    const id = s.vault.accounts[i].phrase || 0;
    return { mnemonic: mnemonic ? null : phrase, wallet: walletsOf(s.vault).find((w) => w.id === id).name };
  },
  // a private key from an Ethereum keystore file (JSON) and its password; neither the file nor the password is kept
  async importKeystore({ json, password }) {
    if (!(await session()).vault) throw new Error('Unlock the wallet first.');
    const { key } = await decryptKeystore(json, password);
    const s = await session();
    if (!s.vault) throw new Error('The wallet locked while the file was being decrypted. Unlock it and try again.');
    const i = addKeyAccount(s.vault, cleanKey(key));
    await saveVault(s.vault);
    await L.set({ selected: i });
    await broadcast('accountsChanged', null);
    return { address: signerOf(s.vault, i).address };
  },
  async importKey({ key }) {
    const s = await session();
    if (!s.vault) throw new Error('Unlock the wallet first.');
    const i = addKeyAccount(s.vault, cleanKey(key));
    await saveVault(s.vault);
    await L.set({ selected: i });
    await broadcast('accountsChanged', null);
    return {};
  },
  async select({ index }) {
    const s = await session();
    if (!s.vault || !s.vault.accounts[index]) throw new Error('No such account.');
    await L.set({ selected: index });
    await broadcast('accountsChanged', null);
    return {};
  },
  async setNetwork({ key }) {
    const l = await local();
    const n = networkByKey(key, l.customNetworks, l.rpcOverrides);
    if (!n) throw new Error('Unknown network.');
    await L.set({ network: key });
    await broadcast('chainChanged', chainHex(n));
    return {};
  },
  // ---- networks: add an EVM network, change the RPC of any network, remove an added one ----
  async addNetwork(args) {
    const l = await local();
    const n = checkCustomNetwork(args || {});
    const others = l.customNetworks.filter((x) => x.key !== n.key);
    if (others.length >= MAX_CUSTOM) throw new Error('The network list is full: remove one first.');
    await checkRpcChain(n.rpc, n.id);
    await L.set({ customNetworks: [...others, n] });
    return { network: n };
  },
  async setRpc({ key, rpc }) {
    const l = await local();
    const builtIn = NETWORKS[key];
    const added = l.customNetworks.find((x) => x.key === key);
    if (!builtIn && !added) throw new Error('Unknown network.');
    const id = builtIn ? builtIn.id : added.id;
    if (!String(rpc || '').trim()) {
      // back to the built-in RPC (an added network always keeps one of its own)
      if (!builtIn) throw new Error('Enter the RPC address.');
      delete l.rpcOverrides[key];
      await L.set({ rpcOverrides: l.rpcOverrides });
      return {};
    }
    const url = checkRpcUrl(rpc);
    await checkRpcChain(url, id);
    if (builtIn) {
      l.rpcOverrides[key] = url;
      await L.set({ rpcOverrides: l.rpcOverrides });
    } else {
      await L.set({ customNetworks: l.customNetworks.map((x) => (x.key === key ? { ...x, rpc: url } : x)) });
    }
    if (l.network === key) await broadcast('chainChanged', '0x' + id.toString(16));
    return {};
  },
  async removeNetwork({ key }) {
    const l = await local();
    if (!l.customNetworks.some((x) => x.key === key)) throw new Error('Only networks you added can be removed.');
    delete l.tokens[key];
    await L.set({ customNetworks: l.customNetworks.filter((x) => x.key !== key), tokens: l.tokens, ...(l.network === key ? { network: 'mainnet' } : {}) });
    if (l.network === key) await broadcast('chainChanged', chainHex(NETWORKS.mainnet));
    return {};
  },
  async balance() {
    const { address, l } = await current();
    if (!address) return { balance: null };
    return { balance: formatEther(await reader(netOf(l)).getBalance({ address })) };
  },
  // For the amount shortcuts of the Send screen: the coin balance and what to keep back for the fee of a plain
  // transfer. The reserve is twice the highest fee the transfer can cost now, because the fee can move before the
  // transaction is sent; on OysBio Chain that is a tiny fraction of a coin.
  async spendable(args) {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const c = reader(netOf(l));
    const to = isAddress(String((args && args.to) || '')) ? getAddress(args.to) : address;
    const [balance, fees, gas] = await Promise.all([
      c.getBalance({ address }),
      c.estimateFeesPerGas(),
      c.estimateGas({ account: address, to, value: 0n }).catch(() => 21000n),
    ]);
    const reserve = gas * (fees.maxFeePerGas || fees.gasPrice || 0n) * 2n;
    return { balance: balance.toString(), reserve: reserve.toString() };
  },
  async quote(args) {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const n = reviewedNet(l, args, false);
    return feeQuote(n, await buildSend(n, address, args), address);
  },
  async send(args) {
    const { account, address, l } = await current();
    if (!account) throw new Error('Unlock the wallet first.');
    const n = reviewedNet(l, args, true);
    return { hash: await sendFrom(account, n, await buildSend(n, address, args)) };
  },
  // OysBio DeFi: the token list (checked against the built-in contracts), a quote from the router, the swap
  // the private bridge: read only (the private balance and its proofs live in the OysBio app)
  async privateInfo() {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const n = netOf(l);
    return privateInfo(n.oysbio ? n : NETWORKS.mainnet);
  },
  // ---- the bridge between other chains, inside the wallet (core/bridge.js) ----
  async bridgeInfo() {
    const { address } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const now = Date.now();
    if (!bridgeCache.info || now - bridgeCache.at > 60000) bridgeCache = { info: await bridgeInfo(), at: now };
    return bridgeCache.info;
  },
  async bridgeBalance({ from }) {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const info = bridgeCache.info || (await bridgeInfo());
    const a = (info.assets || []).find((x) => x.id === from);
    if (!a || !a.chainId) return { balance: null };
    const n = networkById(a.chainId, l.customNetworks, l.rpcOverrides);
    if (!n) return { balance: null };
    const c = reader(n);
    const balance = a.token ? await c.readContract({ address: a.token, abi: erc20Abi, functionName: 'balanceOf', args: [address] }) : await c.getBalance({ address });
    // the coin also pays the network fee: Max keeps a reserve for it (twice the fee of a plain transfer, at least)
    let reserve = 0n;
    if (!a.token) {
      const fees = await c.estimateFeesPerGas().catch(() => ({}));
      reserve = 2n * 250000n * (fees.maxFeePerGas || fees.gasPrice || 0n);
    }
    return { balance: balance.toString(), reserve: reserve.toString(), decimals: a.decimals, symbol: a.symbol, network: n.name };
  },
  async bridgeRoutes(args) {
    const { address } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const info = bridgeCache.info || (await bridgeInfo());
    if (!info.enabled) throw new Error(info.reason);
    return { routes: await bridgeRoutes({ mode: args.mode === 'private' ? 'private' : 'standard', from: String(args.from), to: String(args.to), amount: String(args.amount), routers: info.routers }) };
  },
  // a firm quote, checked, with the network fee of what will be signed; kept for "Confirm" for two minutes
  async bridgePrepare(args) {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    const info = bridgeCache.info || (await bridgeInfo());
    if (!info.enabled) throw new Error(info.reason);
    const plan = await bridgePrepare({ info, mode: args.mode === 'private' ? 'private' : 'standard', router: String(args.router || ''), from: String(args.from), to: String(args.to), amount: String(args.amount), sender: address, recipient: String(args.recipient || '').trim() || address, estimates: Array.isArray(args.estimates) ? args.estimates : [] });
    const n = networkById(plan.chainId, l.customNetworks, l.rpcOverrides);
    if (!n) throw new Error(`Add ${plan.fromChain} under Settings, Networks first.`);
    // the network fee: of the transfer itself (the approval, when one is needed, comes on top and is shown apart)
    let fee = null;
    try {
      const value = BigInt(plan.tx.value);
      const q = plan.approve ? await feeQuote(n, { to: plan.approve.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [plan.approve.spender, BigInt(plan.approve.amount)] }) }, address) : await feeQuote(n, { to: plan.tx.to, data: plan.tx.data === '0x' ? undefined : plan.tx.data, value }, address);
      fee = { maxFee: q.maxFee, balance: q.balance, enough: q.enough, symbol: n.symbol, ofApprove: !!plan.approve };
    } catch (e) {
      const m = e.shortMessage || e.message || '';
      fee = /insufficient|exceeds the balance|funds/i.test(m) ? { short: true, symbol: n.symbol } : { error: m.slice(0, 160), symbol: n.symbol };
    }
    const id = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    await S.set({ bridgePlan: { id, at: Date.now(), plan, account: address.toLowerCase() } });
    return { id, plan: { ...plan, network: n.name }, fee };
  },
  async bridgeConfirm({ id }) {
    const { s, account, address, l } = await current();
    if (!account) throw new Error('Unlock the wallet first.');
    const saved = (await S.get('bridgePlan')).bridgePlan;
    if (!saved || saved.id !== id || saved.account !== address.toLowerCase()) throw new Error('This review is no longer current. Review again.');
    if (Date.now() - saved.at > 120000) throw new Error('This quote is more than two minutes old. Review again for a fresh one.');
    await S.remove('bridgePlan');
    const p = saved.plan;
    const n = networkById(p.chainId, l.customNetworks, l.rpcOverrides);
    if (!n) throw new Error(`Add ${p.fromChain} under Settings, Networks first.`);
    const c = reader(n);
    if (p.approve) {
      const have = await c.readContract({ address: p.approve.token, abi: erc20Abi, functionName: 'allowance', args: [address, p.approve.spender] });
      if (have < BigInt(p.approve.amount)) {
        // USDT on Ethereum refuses a new allowance over one that is not zero
        if (have > 0n) {
          const h0 = await sendFrom(account, n, { to: p.approve.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [p.approve.spender, 0n] }) });
          await c.waitForTransactionReceipt({ hash: h0, timeout: 180000 });
        }
        const h1 = await sendFrom(account, n, { to: p.approve.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [p.approve.spender, BigInt(p.approve.amount)] }) });
        const r1 = await c.waitForTransactionReceipt({ hash: h1, timeout: 180000 });
        if (r1.status !== 'success') throw new Error('The approval failed. Nothing was bridged.');
      }
    }
    const hash = await sendFrom(account, n, { to: p.tx.to, data: p.tx.data && p.tx.data !== '0x' ? p.tx.data : undefined, value: BigInt(p.tx.value) });
    const job = {
      router: p.router, mode: p.mode, hash, chainId: p.chainId, track: p.track || {}, depositAddress: p.depositAddress || null, from: p.from, to: p.to, amount: p.amount,
      amountOut: p.amountOut, minOut: p.minOut, recipient: p.recipient, fromSymbol: p.fromSymbol, toSymbol: p.toSymbol, fromChain: p.fromChain, toChain: p.toChain,
      fromDecimals: p.fromDecimals, toDecimals: p.toDecimals, explorer: n.explorer || '', created: Date.now(), state: 'run', label: 'Sent', outTx: null,
    };
    const prev = (await L.get('bridgeJobs')).bridgeJobs || [];
    await L.set({ bridgeJobs: [job, ...prev].slice(0, 20) });
    return { hash, job };
  },
  async bridgeJobs() {
    const { address } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    let jobs = (await L.get('bridgeJobs')).bridgeJobs || [];
    const open = jobs.filter((j) => !BRIDGE_TERMINAL.includes(j.state) && Date.now() - j.created < 3 * 86400000).slice(0, 5);
    const fresh = await Promise.all(open.map((j) => bridgeStatus(j).then((s) => ({ hash: j.hash, s })).catch(() => null)));
    if (fresh.some(Boolean)) {
      jobs = jobs.map((j) => { const f = fresh.find((x) => x && x.hash === j.hash); return f ? { ...j, state: f.s.state, label: f.s.label || j.label, outTx: f.s.outTx || j.outTx } : j; });
      await L.set({ bridgeJobs: jobs });
    }
    return { jobs: jobs.slice(0, 6).map((j) => ({ ...j, trackUrl: bridgeTrackUrl(j) })) };
  },
  async swapInfo() {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    return dexInfo(netOf(l));
  },
  async swapQuote(args) {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    return quoteSwap(reviewedNet(l, args, false), address, args || {});
  },
  async swap(args) {
    const { account, address, l } = await current();
    if (!account) throw new Error('Unlock the wallet first.');
    const n = reviewedNet(l, args, true);
    // a fresh quote at the moment of sending; the swap must still give at least the minimum the user reviewed
    const q = await quoteSwap(n, address, args || {});
    if (q.impact > MAX_IMPACT) throw new Error('The price impact is above 15%. Swap a smaller amount.');
    const reviewed = /^\d{1,78}$/.test(String((args && args.minOut) || '')) ? BigInt(args.minOut) : null;
    if (reviewed != null && reviewed > BigInt(q.minOut) && q.kind === 'swap') q.minOut = reviewed.toString();
    const txs = swapTxs(n, address, q, BigInt(Math.floor(Date.now() / 1000) + 20 * 60));
    const c = reader(n);
    let approveHash = null;
    let hash = null;
    for (const tx of txs) {
      const h = await sendFrom(account, n, tx);
      if (tx.approval) {
        approveHash = h;
        const r = await c.waitForTransactionReceipt({ hash: h, timeout: 120000 });
        if (r.status !== 'success') throw new Error('The approval failed. Nothing was swapped.');
      } else hash = h;
    }
    const r = await c.waitForTransactionReceipt({ hash, timeout: 120000 });
    if (r.status !== 'success') throw new Error(`The swap was cancelled by the contract: the price moved beyond your tolerance. Nothing was swapped (transaction ${hash.slice(0, 10)}…).`);
    return { hash, approveHash, amountIn: q.amountIn, amountOut: q.amountOut, fromSymbol: q.fromSymbol, toSymbol: q.toSymbol, fromDecimals: q.fromDecimals, toDecimals: q.toDecimals, kind: q.kind };
  },
  async portfolio() {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    return portfolio(netOf(l), address, l.tokens[l.network] || []);
  },
  async activityFeed() {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    if (!netOf(l).oysbio) return { rows: null, address, local: true };
    try {
      return { rows: await activity(netOf(l), address), address };
    } catch {
      return { rows: null, address };
    }
  },
  async nftMedia({ token, tokenId, kind }) {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    if (!isAddress(String(token || '')) || !/^\d{1,80}$/.test(String(tokenId)) || !['ERC-721', 'ERC-1155'].includes(kind)) throw new Error('Unknown NFT.');
    const key = `${l.network}:${String(token).toLowerCase()}:${tokenId}`;
    if (mediaCache.size > 80) mediaCache.clear();
    if (!mediaCache.has(key)) mediaCache.set(key, nftMedia(netOf(l), { token, tokenId: String(tokenId), kind }).catch(() => ({ image: null })));
    return await mediaCache.get(key);
  },
  async addToken({ address }) {
    const l = await local();
    const t = await tokenInfo(netOf(l), address);
    const list = (l.tokens[l.network] || []).filter((x) => x.address !== t.address);
    if (list.length >= 40) throw new Error('The token list is full: remove one first.');
    l.tokens[l.network] = [...list, t];
    await L.set({ tokens: l.tokens });
    return { token: t };
  },
  async removeToken({ address }) {
    const l = await local();
    l.tokens[l.network] = (l.tokens[l.network] || []).filter((x) => x.address.toLowerCase() !== String(address).toLowerCase());
    await L.set({ tokens: l.tokens });
    return {};
  },
  async disconnect({ origin }) {
    const l = await local();
    delete l.sites[origin];
    await L.set({ sites: l.sites });
    await broadcast('accountsChanged', null);
    return {};
  },
  async preview({ id }) {
    const { s, address, l } = await current();
    const p = s.pending[id];
    if (!p || p.kind !== 'tx' || !address) return {};
    if (p.payload.network !== l.network) return { quoteError: 'The wallet is on another network than this request.' };
    const n = netOf(l);
    let describe = null;
    try {
      const tx = dappTx(p.payload.tx, address);
      describe = await describeCall(n, tx).catch(() => null);
      return { describe, quote: await feeQuote(n, tx, address) };
    } catch (e) {
      return { describe, quoteError: e.shortMessage || e.message };
    }
  },
  async resolve({ id, approve }) {
    const { s, l, account, address } = await current();
    const p = s.pending[id];
    if (!p) throw new Error('This request is no longer waiting.');
    let out;
    // a transaction or a token is bound to the network the site asked on: if the wallet is on another one now, nothing
    // is sent or added there (OYS-217). A request without a network (none should exist) is treated the same way.
    const moved = (p.kind === 'tx' || p.kind === 'watch') && p.payload.network !== l.network;
    if (!approve) out = E.rejected();
    else if (moved) {
      const was = networkByKey(p.payload.network, l.customNetworks, l.rpcOverrides);
      out = E.internal(`The wallet changed network after this request (asked on ${was ? was.name : 'another network'}, now on ${netOf(l).name}). Nothing was sent: ask again from the site.`);
    } else {
      if (!account) throw new Error('Unlock the wallet first.');
      try {
        if (p.kind === 'connect') {
          l.sites[p.origin] = true;
          await L.set({ sites: l.sites });
          out = { result: p.payload.permissions ? [{ parentCapability: 'eth_accounts' }] : [address] };
        } else if ((p.kind === 'sign' || p.kind === 'typed') && p.payload.who && p.payload.who !== address.toLowerCase()) {
          // asked while locked, or the user picked another account since: never sign with an account the site did not name
          out = E.internal(`This request is for account ${p.payload.who.slice(0, 6)}…${p.payload.who.slice(-4)}, not the account selected now. Nothing was signed.`);
        } else if (p.kind === 'sign') {
          out = { result: await account.signMessage({ message: { raw: p.payload.data } }) };
        } else if (p.kind === 'typed') {
          const t = p.payload.typed;
          const types = { ...t.types };
          delete types.EIP712Domain;
          out = { result: await account.signTypedData({ domain: t.domain, types, primaryType: t.primaryType, message: t.message }) };
        } else if (p.kind === 'watch') {
          await uiActions.addToken({ address: p.payload.token.address });
          out = { result: true };
        } else if (p.kind === 'addChain') {
          const { network: add } = await uiActions.addNetwork({ ...p.payload.network, chainId: p.payload.network.id });
          await uiActions.setNetwork({ key: add.key });
          out = { result: null };
        } else if (p.kind === 'switchChain') {
          if (!networkByKey(p.payload.network, l.customNetworks, l.rpcOverrides)) throw new Error('This network is no longer in the wallet.');
          await uiActions.setNetwork({ key: p.payload.network });
          out = { result: null };
        } else if (p.kind === 'tx') {
          const tx = dappTx(p.payload.tx, address);
          const d = await describeCall(netOf(l), tx).catch(() => null);
          out = { result: await sendFrom(account, netOf(l), tx) };
          if (d && (d.action === 'approve' || (d.action === 'approveAll' && d.approved))) {
            const who = address.toLowerCase();
            const byNet = (l.approvals[l.network] = l.approvals[l.network] || {});
            const entry = d.action === 'approve' ? { kind: 'token', token: d.token.address, spender: d.spender } : { kind: 'all', token: d.contract, spender: d.operator };
            byNet[who] = [...(byNet[who] || []).filter((x) => !(x.kind === entry.kind && x.token.toLowerCase() === entry.token.toLowerCase() && x.spender.toLowerCase() === entry.spender.toLowerCase())), entry].slice(-80);
            await L.set({ approvals: l.approvals });
          }
        } else out = E.internal('Unknown request.');
      } catch (e) {
        out = E.internal(e.shortMessage || e.message || 'The request failed.');
      }
    }
    delete s.pending[id];
    await S.set({ pending: s.pending });
    toRequester(p, { type: 'oys-rpc-result', id: p.reqId, ...out });
    if (approve && p.kind === 'connect' && out.result) toRequester(p, { type: 'oys-event', event: 'accountsChanged', data: null });
    return { error: out.error ? out.error.message : null, result: out.result || null };
  },
  async changePassword({ current: old, next }) {
    const l = await local();
    const { data } = await openBox(String(old || ''), l.box);
    if (typeof next !== 'string' || next.length < 8) throw new Error('Use a new password of at least 8 characters.');
    const { box, keyRaw } = await createBox(next, data);
    await L.set({ box });
    await S.set({ vault: data, keyRaw });
    return {};
  },
  async setAutoLock({ minutes }) {
    if (!AUTO_LOCK_CHOICES.includes(Number(minutes))) throw new Error('Unknown lock time.');
    await L.set({ autoLock: Number(minutes) });
    return {};
  },
  // the currency balances are shown in (0.7.0): one of the list in market-assets.json
  async setFiat({ code }) {
    if (!MARKET.fiats.some((f) => f.code === code)) throw new Error('Unknown currency.');
    await L.set({ fiat: code });
    return {};
  },
  // market prices for the value of balances: GET /api/prices of the OysBio explorer (CoinGecko behind it, cached
  // there). Only the list of coins is asked for, never an address. Kept a minute here; on failure the last answer.
  async prices() {
    const t = Date.now();
    if (priceCache.body && t - priceCache.at < 60000) return priceCache.body;
    try {
      const p = await mainnetApi('/prices');
      if (!p || typeof p !== 'object' || !p.assets || typeof p.assets !== 'object' || !p.fiat || typeof p.fiat !== 'object') throw new Error('bad answer');
      priceCache.body = { source: String(p.source || ''), stale: !!p.stale, updatedAt: Number(p.updatedAt) || null, fiat: p.fiat, assets: p.assets };
      priceCache.at = t;
    } catch (e) {
      if (!priceCache.body) throw new Error('Prices are not available right now.');
    }
    return priceCache.body;
  },
  async approvals() {
    const { address, l } = await current();
    if (!address) throw new Error('Unlock the wallet first.');
    return approvals(netOf(l), address, (l.approvals[l.network] || {})[address.toLowerCase()] || []);
  },
  async revoke({ kind, token, spender, network }) {
    const { account, l } = await current();
    if (!account) throw new Error('Unlock the wallet first.');
    if (!isAddress(String(token || '')) || !isAddress(String(spender || ''))) throw new Error('Unknown permission.');
    return { hash: await sendFrom(account, reviewedNet(l, { network }, true), revokeCall({ kind: kind === 'all' ? 'all' : 'token', token, spender })) };
  },
  async closing() {
    const s = await session();
    if (Object.keys(s.pending).length) return { stay: true };
    await S.set({ windowId: null });
    return { stay: false };
  },
  async reset({ confirm }) {
    if (confirm !== 'RESET') throw new Error('Type RESET to confirm.');
    await L.clear();
    await S.clear();
    await broadcast('accountsChanged', null);
    return {};
  },
};

// An answer goes to the document that asked, never to whatever page the tab shows by then: a site that opened the
// real dApp in a window it controls could otherwise navigate that window to itself before the user approves, and
// receive the dApp's sign-in signature (audit 3 Dec 2026).
function toRequester(p, msg) {
  chrome.tabs.sendMessage(p.tabId, msg, p.documentId ? { documentId: p.documentId } : undefined).catch(() => {});
}

async function ask(kind, origin, tabId, reqId, payload, documentId) {
  const s = await session();
  const mine = Object.values(s.pending).filter((p) => p.origin === origin);
  if (mine.length >= MAX_PENDING_PER_SITE) return E.busy();
  const id = crypto.randomUUID();
  s.pending[id] = { kind, origin, tabId, documentId: documentId || null, reqId, payload, at: Date.now() };
  await S.set({ pending: s.pending });
  let open = false;
  if (s.windowId != null) {
    try {
      await chrome.windows.update(s.windowId, { focused: true });
      open = true;
    } catch {
      open = false;
    }
  }
  if (!open) {
    const w = await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?approve=1'), type: 'popup', width: 380, height: 640 });
    await S.set({ windowId: w.id });
  }
  return { pending: true };
}

const READ_ONLY = /^(eth|net|web3)_[A-Za-z]+$/;
// zero-width, direction marks and overrides, isolates, word joiner, byte-order mark
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const NEVER = new Set(['eth_sign', 'eth_signTransaction', 'eth_signTypedData', 'eth_signTypedData_v1', 'eth_signTypedData_v3', 'eth_coinbase', 'eth_mining', 'eth_getEncryptionPublicKey', 'eth_decrypt']);

async function handleRpc(msg, sender) {
  let origin;
  try {
    // the browser's own record of the page's origin where it has one (Chrome 80+), else the URL's
    origin = sender.origin && sender.origin !== 'null' ? sender.origin : new URL(sender.url).origin;
  } catch {
    return E.internal('Unknown page.');
  }
  if (!/^https?:\/\//.test(origin) || !sender.tab) return E.unsupported('this page');
  if (msg.method === 'oys_hello') return { result: await dropStale(sender) };
  const method = String(msg.method || '');
  const params = Array.isArray(msg.params) ? msg.params : msg.params == null ? [] : [msg.params];
  const { l, address } = await current();
  const n = netOf(l);
  const connected = !!l.sites[origin];
  const tabId = sender.tab.id;

  switch (method) {
    case 'eth_chainId':
      return { result: chainHex(n) };
    case 'net_version':
      return { result: String(n.id) };
    case 'eth_accounts':
      return { result: connected && address ? [address] : [] };
    case 'eth_requestAccounts':
      if (connected && address) return { result: [address] };
      return ask('connect', origin, tabId, msg.id, {}, sender.documentId);
    case 'wallet_requestPermissions':
      return ask('connect', origin, tabId, msg.id, { permissions: true }, sender.documentId);
    case 'wallet_getPermissions':
      return { result: connected ? [{ parentCapability: 'eth_accounts' }] : [] };
    case 'wallet_revokePermissions':
      await uiActions.disconnect({ origin });
      return { result: null };
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain': {
      const p0 = params[0] || {};
      const target = networkById(parseInt(String(p0.chainId), 16), l.customNetworks, l.rpcOverrides);
      if (target) {
        if (target.key === n.key) return { result: null };
        // a connected site may change the network the wallet is on; any other page asks, and the user decides (audit
        // 1 Dec 2026: no page may switch it silently; 0.7.1: "Add to wallet" buttons of sites that are not connected,
        // such as oys.bio, ended in an error instead of asking, decided 2 Dec 2026). No address is shared by switching.
        if (!connected) return ask('switchChain', origin, tabId, msg.id, { network: target.key }, sender.documentId);
        await uiActions.setNetwork({ key: target.key });
        return { result: null };
      }
      if (method === 'wallet_switchEthereumChain') return E.chain();
      // a network the wallet does not know: shown to the user, who decides; its RPC is checked when it is added
      let add;
      try {
        add = checkCustomNetwork({
          chainId: p0.chainId, name: p0.chainName, rpc: Array.isArray(p0.rpcUrls) ? p0.rpcUrls[0] : '',
          symbol: p0.nativeCurrency && p0.nativeCurrency.symbol, explorer: Array.isArray(p0.blockExplorerUrls) ? p0.blockExplorerUrls[0] || '' : '',
        }, { fromSite: true });
        if (p0.nativeCurrency && Number(p0.nativeCurrency.decimals) !== 18) throw new Error('Only networks whose coin has 18 decimals can be added.');
      } catch (e) {
        return E.params(e.message);
      }
      return ask('addChain', origin, tabId, msg.id, { network: add }, sender.documentId);
    }
    case 'wallet_watchAsset': {
      if (!connected) return E.unauthorized();
      const w = params[0] && params[0].type ? params[0] : msg.params;
      if (!w || w.type !== 'ERC20' || !w.options) return E.unsupported('assets other than ERC-20 tokens');
      try {
        return ask('watch', origin, tabId, msg.id, { token: await tokenInfo(n, w.options.address), network: n.key }, sender.documentId);
      } catch (e) {
        return E.params(e.message);
      }
    }
    case 'personal_sign': {
      if (!connected) return E.unauthorized();
      // Standard order is [message, address]; some sites send [address, message]. The message may be
      // hex or, as many sites send it (and MetaMask accepts), plain text.
      const [p0, p1] = params;
      const swapped = isAddress(String(p0 || '')) && !isAddress(String(p1 || ''));
      const message = swapped ? p1 : p0;
      const who = swapped ? p0 : p1;
      if (typeof message !== 'string' || !message) return E.params('personal_sign needs a message.');
      if (message.length > 200000) return E.params('The message is too long.');
      const data = isHex(message) ? message : stringToHex(message);
      if (address && isAddress(String(who || '')) && who.toLowerCase() !== address.toLowerCase()) return E.unauthorized();
      let text = null;
      let hidden = false;
      try {
        const t = hexToString(data);
        // direction overrides and zero-width characters can make a message read differently from what is signed:
        // they are shown as [U+202E] and the screen says so (audit 3 Dec 2026)
        if (/^[\x09\x0a\x0d\x20-\x7e -￿]*$/.test(t)) text = t.replace(INVISIBLE, (c) => { hidden = true; return `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`; });
      } catch {
        text = null;
      }
      return ask('sign', origin, tabId, msg.id, { data, text, hidden, who: isAddress(String(who || '')) ? who.toLowerCase() : null }, sender.documentId);
    }
    case 'eth_signTypedData_v4': {
      if (!connected) return E.unauthorized();
      let typed;
      try {
        typed = typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1];
      } catch {
        return E.params('The typed data is not valid JSON.');
      }
      if (!typed || !typed.types || !typed.primaryType || !typed.message || !typed.domain) return E.params('The typed data is incomplete.');
      if (typed.domain.chainId != null && Number(typed.domain.chainId) !== n.id) return E.params(`The typed data is for chain ${Number(typed.domain.chainId)}, but the wallet is on ${n.name} (${n.id}).`);
      // the account the site asks to sign with (params[0]) must be this one (audit 3 Dec 2026)
      const signer = isAddress(String(params[0] || '')) ? String(params[0]).toLowerCase() : null;
      if (address && signer && signer !== address.toLowerCase()) return E.unauthorized();
      return ask('typed', origin, tabId, msg.id, { typed, who: signer }, sender.documentId);
    }
    case 'eth_sendTransaction': {
      if (!connected) return E.unauthorized();
      // a site that names the chain of its transaction must name the one the wallet is on
      const chainOfTx = params[0] && params[0].chainId != null ? Number(params[0].chainId) : null;
      if (chainOfTx != null && chainOfTx !== n.id) return E.params(`The transaction is for chain ${chainOfTx}, but the wallet is on ${n.name} (${n.id}).`);
      if (address) {
        try {
          dappTx(params[0], address);
        } catch (e) {
          return E.params(e.message);
        }
      }
      // the request keeps the network it was made on: it is shown and sent there, or not at all (seventh audit pass,
      // 1 Dec 2026, OYS-217: a connected site could switch the wallet to another chain while the confirmation was open,
      // and the transaction went out on that chain)
      return ask('tx', origin, tabId, msg.id, { tx: params[0], network: n.key }, sender.documentId);
    }
    default:
      if (NEVER.has(method) || !READ_ONLY.test(method)) return E.unsupported(method);
      try {
        return { result: await reader(n).request({ method, params }) };
      } catch (e) {
        return rpcError(typeof e.code === 'number' ? e.code : -32603, e.shortMessage || e.message || 'RPC request failed.');
      }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || sender.id !== chrome.runtime.id) return false;
  if (msg.type === 'oys-ui') {
    const fromPage = sender.url && sender.url.startsWith(chrome.runtime.getURL(''));
    const fn = fromPage && uiActions[msg.action];
    if (!fn) {
      respond({ error: 'Not allowed.' });
      return false;
    }
    // the lock time is checked before opening the popup counts as activity
    lockIfIdle()
      .then(touch)
      .then(() => fn(msg.args || {}))
      .then((r) => respond({ ok: true, ...r }))
      .catch((e) => respond({ error: e.shortMessage || e.message || 'Something went wrong.' }));
    return true;
  }
  if (msg.type === 'oys-rpc') {
    handleRpc(msg, sender)
      .then(respond)
      .catch((e) => respond(E.internal(e.message || 'Wallet error.')));
    return true;
  }
  return false;
});

chrome.windows.onRemoved.addListener(async (id) => {
  const s = await session();
  if (s.windowId !== id) return;
  for (const p of Object.values(s.pending)) toRequester(p, { type: 'oys-rpc-result', id: p.reqId, ...E.rejected() });
  await S.set({ windowId: null, pending: {} });
});

// A new page in a tab (the content script says hello at every page load): requests of the page that was there before
// are dropped, so the user is never asked to approve for a page that is gone (audit 3 Dec 2026).
async function dropStale(sender) {
  if (!sender.tab || !sender.documentId) return 0;
  const s = await session();
  const stale = Object.entries(s.pending).filter(([, p]) => p.tabId === sender.tab.id && p.documentId && p.documentId !== sender.documentId);
  if (!stale.length) return 0;
  for (const [k] of stale) delete s.pending[k];
  await S.set({ pending: s.pending });
  return stale.length;
}
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await session();
  const gone = Object.keys(s.pending).filter((k) => s.pending[k].tabId === tabId);
  if (!gone.length) return;
  for (const k of gone) delete s.pending[k];
  await S.set({ pending: s.pending });
});

// created once: creating it again at every service-worker start would reset its timer, and a page that wakes the
// worker more often than once a minute would keep it from ever firing
chrome.alarms.get('oys-autolock').then((a) => { if (!a) chrome.alarms.create('oys-autolock', { periodInMinutes: 1 }); });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'oys-autolock') return;
  const s = await session();
  // waiting site requests do not keep the wallet open (any page can make one); approving them asks for the password
  if (idleTooLong(await local(), s)) await lock();
});
