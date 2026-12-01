(() => {
  if (window.oysbio && window.oysbio.isOysBio) return;
  const TO_PAGE = 'oysbio-wallet:page';
  const TO_WALLET = 'oysbio-wallet:wallet';
  const waiting = new Map();
  const listeners = new Map();
  let chainId = null;
  let accounts = [];

  class ProviderError extends Error {
    constructor(e) {
      super((e && e.message) || 'Request failed.');
      this.code = (e && e.code) || -32603;
      if (e && e.data !== undefined) this.data = e.data;
    }
  }
  const emit = (event, data) => {
    for (const fn of [...(listeners.get(event) || [])]) {
      try {
        fn(data);
      } catch (err) {
        console.error(err);
      }
    }
  };

  function request(args) {
    if (!args || typeof args !== 'object' || typeof args.method !== 'string') return Promise.reject(new ProviderError({ code: -32602, message: 'request() needs { method, params }.' }));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, method: args.method });
      window.postMessage({ target: TO_WALLET, id, method: args.method, params: args.params }, window.location.origin);
    });
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== window.location.origin) return;
    const m = e.data;
    if (!m || m.target !== TO_PAGE) return;
    if (m.kind === 'result') {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) return w.reject(new ProviderError(m.error));
      if (w.method === 'eth_requestAccounts' || w.method === 'eth_accounts') accounts = m.result || [];
      if (w.method === 'eth_chainId') chainId = m.result;
      w.resolve(m.result);
    } else if (m.kind === 'event') {
      if (m.event === 'accountsChanged') {
        const next = m.data || [];
        if (JSON.stringify(next) === JSON.stringify(accounts)) return;
        accounts = next;
        emit('accountsChanged', next);
      } else if (m.event === 'chainChanged') {
        if (m.data === chainId) return;
        chainId = m.data;
        emit('chainChanged', m.data);
      }
    }
  });

  const provider = {
    isOysBio: true,
    request,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return provider;
    },
    removeListener(event, fn) {
      if (listeners.has(event)) listeners.get(event).delete(fn);
      return provider;
    },
    enable: () => request({ method: 'eth_requestAccounts' }),
  };
  provider.addListener = provider.on;
  provider.off = provider.removeListener;
  Object.freeze(provider);

  const icon =
    'data:image/svg+xml;base64,' +
    // the app icon of the OYS BIO CHAIN logo package (forest square, linked rings, lime diamond), at 64 px
    btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14.93" fill="#072E2B"/><g transform="translate(32 32) scale(0.431) translate(-60 -50)"><mask id="a" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="100"><rect width="120" height="100" fill="#fff"/><path d="M 66.73 78.53 A 30 30 0 0 1 54.42 70.84" fill="none" stroke="#000" stroke-width="12"/></mask><mask id="b" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="100"><rect width="120" height="100" fill="#fff"/><path d="M 53.27 21.47 A 30 30 0 0 1 65.58 29.16" fill="none" stroke="#000" stroke-width="12"/></mask><circle cx="44" cy="50" r="30" fill="none" stroke="#F3F7EE" stroke-width="6" mask="url(#a)"/><circle cx="76" cy="50" r="30" fill="none" stroke="#F3F7EE" stroke-width="6" mask="url(#b)"/><rect x="56.6" y="46.6" width="6.8" height="6.8" transform="rotate(45 60 50)" fill="#B9F055"/></g></svg>');
  const info = Object.freeze({ uuid: crypto.randomUUID(), name: 'OysBio Wallet', icon, rdns: 'bio.oys.wallet' });
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce);
  announce();

  try {
    Object.defineProperty(window, 'oysbio', { value: provider, writable: false, configurable: false });
  } catch {
    return;
  }
  if (!window.ethereum) {
    try {
      window.ethereum = provider;
      window.dispatchEvent(new Event('ethereum#initialized'));
    } catch {
      return;
    }
  }
  request({ method: 'eth_chainId' }).catch(() => {});
})();
