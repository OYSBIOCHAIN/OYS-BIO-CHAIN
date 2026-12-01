// The OysBio Chain Mainnet explorer API, in the shape the app's own api.js has, for the files the wallet shares with
// the app (xchain-client.js): the bridge between other chains lives on the mainnet explorer. The wallet has a host
// permission for it, so the browser lets the extension read it.
const BASE = 'https://explorer.oys.bio/api';

async function answer(r) {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `The explorer answered ${r.status}.`), { status: r.status });
  return j;
}

export async function api(path) {
  return answer(await fetch(BASE + path, { credentials: 'omit', signal: AbortSignal.timeout(20000) }));
}

export async function post(path, body) {
  return answer(await fetch(BASE + path, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(30000) }));
}
