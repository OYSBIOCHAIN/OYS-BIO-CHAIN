export async function getSafeBlock(client) {
  const b = await client.request({ method: 'eth_getBlockByNumber', params: ['safe', false] });
  return b ? { number: BigInt(b.number), hash: b.hash, timestamp: BigInt(b.timestamp) } : null;
}

export async function isSafe(client, receipt) {
  const safe = await getSafeBlock(client);
  if (!safe || safe.number < receipt.blockNumber) return false;
  const b = await client.request({ method: 'eth_getBlockByNumber', params: ['0x' + receipt.blockNumber.toString(16), false] });
  return !!b && b.hash === receipt.blockHash;
}

export async function waitForSafe(client, { hash, timeout = 180_000, pollingInterval = 1500, onStatus } = {}) {
  const end = Date.now() + timeout;
  let receipt = await client.waitForTransactionReceipt({ hash, timeout });
  if (receipt.status !== 'success') throw new Error(`Transaction ${hash} reverted in block ${receipt.blockNumber}`);
  onStatus && onStatus('included');
  while (Date.now() < end) {
    const r = await client.getTransactionReceipt({ hash }).catch(() => null);
    if (!r) throw new Error(`Transaction ${hash} is no longer on the canonical chain`);
    receipt = r;
    if (await isSafe(client, receipt)) {
      onStatus && onStatus('safe');
      return receipt;
    }
    await new Promise((res) => setTimeout(res, pollingInterval));
  }
  throw new Error(`Transaction ${hash} was not Safe within ${timeout / 1000} s (validators offline? the chain may be running in fallback mode)`);
}
