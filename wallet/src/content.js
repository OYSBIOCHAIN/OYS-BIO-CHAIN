const TO_PAGE = 'oysbio-wallet:page';
const TO_WALLET = 'oysbio-wallet:wallet';
const post = (payload) => window.postMessage({ target: TO_PAGE, ...payload }, window.location.origin);

async function ask(id, method, params) {
  try {
    return await chrome.runtime.sendMessage({ type: 'oys-rpc', id, method, params });
  } catch {
    return { error: { code: -32603, message: 'OysBio Wallet was updated or turned off. Reload this page.' } };
  }
}

window.addEventListener('message', async (e) => {
  if (e.source !== window || e.origin !== window.location.origin) return;
  const m = e.data;
  if (!m || m.target !== TO_WALLET || typeof m.id !== 'string' || typeof m.method !== 'string') return;
  const r = await ask(m.id, m.method, m.params);
  if (r && r.pending) return;
  post({ kind: 'result', id: m.id, result: r && r.result, error: r && r.error });
});

chrome.runtime.onMessage.addListener(async (m) => {
  if (!m) return;
  if (m.type === 'oys-rpc-result') post({ kind: 'result', id: m.id, result: m.result, error: m.error });
  if (m.type === 'oys-event') {
    if (m.event === 'accountsChanged') {
      const r = await ask('event', 'eth_accounts', []);
      post({ kind: 'event', event: 'accountsChanged', data: (r && r.result) || [] });
    } else post({ kind: 'event', event: m.event, data: m.data });
  }
});
