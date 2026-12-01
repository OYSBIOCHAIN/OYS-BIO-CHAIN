import { getAddress } from 'viem';
import { createSiweMessage } from 'viem/siwe';

export class ExplorerError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'ExplorerError';
    this.status = status;
    this.body = body;
  }
}

// One path part, encoded so that it stays in its place ("." and ".." would move up a level even when encoded).
const seg = (v) => {
  const s = encodeURIComponent(String(v));
  if (s === '' || s === '.' || s === '..') throw new ExplorerError(`Not a valid value: "${v}"`, 400, null);
  return s;
};
const json = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

// The session cookie the explorer sets at sign-in (Node; a browser keeps cookies itself).
function sessionCookie(headers) {
  const all = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean);
  const pick = all.find((c) => /^oys_session/.test(c)) || all[0];
  return pick ? pick.split(';')[0] : '';
}

export function createExplorerClient(opts = {}) {
  const apiUrl = String(opts.apiUrl || (opts.chain && opts.chain.blockExplorers && opts.chain.blockExplorers.default.apiUrl) || '').replace(/\/+$/, '');
  if (!apiUrl) throw new Error('createExplorerClient: pass { chain } or { apiUrl }');
  const site = new URL(apiUrl.replace(/\/api$/, '') + '/');
  const f = opts.fetch || globalThis.fetch;
  const apiKey = opts.apiKey || (typeof process !== 'undefined' && process.env && process.env.OYSBIO_API_KEY) || '';
  let cookie = '';

  async function send(url, { method = 'GET', body } = {}) {
    const r = await f(url, {
      method,
      headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(apiKey ? { 'x-api-key': apiKey } : {}) },
      body: body !== undefined ? json(body) : undefined,
    });
    const set = sessionCookie(r.headers);
    if (set) cookie = set;
    const text = await r.text().catch(() => '');
    let j;
    try { j = text ? JSON.parse(text) : {}; } catch { j = { text: text.slice(0, 300) }; }
    if (!r.ok) throw new ExplorerError((j && j.error) || `HTTP ${r.status}`, r.status, j);
    return j;
  }
  function request(path, { method = 'GET', body, query } = {}) {
    const qs = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])).toString() : '';
    return send(apiUrl + path + (qs ? `?${qs}` : ''), { method, body });
  }
  const get = (path, query) => request(path, { query });
  const post = (path, body) => request(path, { method: 'POST', body });

  return {
    apiUrl,
    /** Server-Sent Events stream of new blocks and reorganisations: new EventSource(explorer.liveUrl). */
    liveUrl: `${apiUrl}/live`,
    request,

    // network
    stats: () => get('/stats'),
    health: ({ strict } = {}) => get('/health', { strict: strict ? 1 : undefined }),
    status: () => get('/status'),
    governance: () => get('/governance'),
    treasury: ({ page } = {}) => get('/governance/treasury', { page }),
    charts: () => get('/charts'),
    validators: () => get('/validators'),
    validatorPerformance: ({ window } = {}) => get('/validators/performance', { window }),
    validatorVotes: ({ page } = {}) => get('/validators/votes', { page }),
    networks: () => send(new URL('/api/networks', site).href),

    // blocks and transactions
    blocks: ({ page, limit, before } = {}) => get('/blocks', { page, limit, before }),
    block: (id) => get(`/block/${seg(id)}`),
    txs: ({ page, limit } = {}) => get('/txs', { page, limit }),
    tx: (hash) => get(`/tx/${seg(hash)}`),
    pending: () => get('/pending'),

    // addresses and tokens
    address: (address, { tab, page } = {}) => get(`/address/${seg(address)}`, { tab, page }),
    accounts: ({ page } = {}) => get('/accounts', { page }),
    tokens: () => get('/tokens'),
    token: (address, { tab, page } = {}) => get(`/token/${seg(address)}`, { tab, page }),
    search: (q) => get('/search', { q }),
    nft: (contract, tokenId) => get(`/nft/${seg(contract)}/${seg(tokenId)}`),

    // contracts
    contracts: ({ page } = {}) => get('/contracts', { page }),
    contract: (address) => get(`/contract/${seg(address)}`),
    call: ({ to, data, from }) => post('/call', { to, data, from }),
    solcVersions: () => get('/solc/versions'),

    // Multi-Send and multisig
    multisend: ({ address } = {}) => get('/multisend', { address }),
    multisig: () => get('/multisig'),
    safes: (owner) => get('/multisig/safes', { owner }),
    safe: (address) => get(`/multisig/safe/${seg(address)}`),
    proposeSafeTx: ({ safe, tx, signature, note }) => post('/multisig/propose', { safe, tx, signature, note }),
    signSafeTx: ({ safeTxHash, signature }) => post('/multisig/sign', { safeTxHash, signature }),

    // faucet (testnet)
    faucet: () => get('/faucet'),
    requestFaucet: (address) => post('/faucet', { address }),

    // private transactions (testnet)
    privacy: () => get('/privacy'),
    privacyEvents: () => get('/privacy/events'),
    privacySet: () => get('/privacy/set'),
    privacyRelay: ({ withdrawal, proof, scope }) => post('/privacy/relay', { withdrawal, proof, scope }),

    // mining and validator staking (testnet)
    mining: () => get('/mining'),
    miningRecent: () => get('/mining/recent'),
    miningAddress: (address) => get(`/mining/address/${seg(address)}`),
    miningSubmit: ({ epoch, beneficiary, feeRecipient, feeBps, nonce }) => post('/mining/submit', { epoch, beneficiary, feeRecipient, feeBps, nonce }),
    staking: () => get('/staking'),
    stakingOperator: (address) => get(`/staking/operator/${seg(address)}`),

    // OysBio DeFi
    swap: () => get('/swap'),
    swapTrades: ({ pair, limit } = {}) => get('/swap/trades', { pair, limit }),
    swapCandles: ({ pair, interval, limit } = {}) => get('/swap/candles', { pair, interval, limit }),
    swapAccount: (address) => get(`/swap/account/${seg(address)}`),
    market: () => get('/market'),
    marketHeld: (address) => get(`/market/held/${seg(address)}`),

    // bridge and OysBio Intents (testnet)
    bridge: () => get('/bridge'),
    bridgeMessage: (id) => get(`/bridge/message/${seg(id)}`),
    bridgeAccount: (address) => get(`/bridge/account/${seg(address)}`),
    intents: () => get('/intents'),
    intentsQuote: (ask) => post('/intents/quote', ask),
    intentsStatus: (depositAddress) => get('/intents/status', { depositAddress }),
    intentsDepositTx: ({ depositAddress, txHash, chain }) => post('/intents/deposit-tx', { depositAddress, txHash, chain }),

    // sign-in (EIP-4361) and contract verification
    async signIn(account) {
      const { nonce } = await get('/auth/nonce');
      const stats = await get('/stats');
      const message = createSiweMessage({
        domain: site.host, address: getAddress(account.address), uri: site.origin, version: '1', chainId: stats.network.chainId, nonce,
        issuedAt: new Date(), expirationTime: new Date(Date.now() + 10 * 60 * 1000),
        statement: 'Sign in to OysBio Explorer to verify contract source code. This does not send a transaction or cost any fee.',
      });
      const signature = await account.signMessage({ message });
      return post('/auth/login', { message, signature });
    },
    signOut: () => post('/auth/logout', {}),
    me: () => get('/auth/me'),
    verify: ({ address, compilerVersion, contractName, standardJson }) =>
      post('/verify', { address, compilerVersion, mode: 'standard-json', contractName, standardJson: typeof standardJson === 'string' ? standardJson : JSON.stringify(standardJson) }),
  };
}
