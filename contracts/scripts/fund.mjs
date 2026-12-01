import path from 'node:path';
import { parseEther, formatEther, getAddress } from 'viem';
import { ROOT, args, network, loadAccount, wallet } from './net.mjs';

const a = args();
const net = network(a.get('network', 'testnet'), a.get('rpc'));
if (!net.info.testnet) throw new Error('fund.mjs runs on testnets only.');
const from = loadAccount(path.join(ROOT, 'keys', net.name, 'dev-allocations'), a.get('from'));
const to = getAddress(a.get('to'));
const amount = parseEther(String(a.get('amount')));
const hash = await wallet(net, from).sendTransaction({ to, value: amount });
const r = await net.pub.waitForTransactionReceipt({ hash });
console.log(`${formatEther(amount)} ${net.info.symbol} ${from.address} -> ${to}: ${r.status} (${hash})`);
console.log(`balance now ${formatEther(await net.pub.getBalance({ address: to }))}`);
