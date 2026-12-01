import { createPublicClient, createWalletClient, formatEther, http, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { oysbioChain, waitForSafe, createExplorerClient } from '@oysbio/sdk';

const [to, amount = '0.01'] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{40}$/.test(to || '')) throw new Error('usage: node send-and-wait.mjs <recipient> [amount]');
const network = process.env.OYSBIO_NETWORK || 'testnet';
const chain = oysbioChain(network, { rpcUrl: process.env.OYSBIO_RPC_URL, explorerUrl: process.env.OYSBIO_EXPLORER_URL });
const account = privateKeyToAccount(process.env.PRIVATE_KEY);
const wallet = createWalletClient({ chain, account, transport: http() });
const client = createPublicClient({ chain, transport: http() });

console.log(`${chain.name}: ${account.address} has ${formatEther(await client.getBalance({ address: account.address }))} ${chain.nativeCurrency.symbol}`);
const hash = await wallet.sendTransaction({ to, value: parseEther(amount) });
console.log(`sent ${amount} ${chain.nativeCurrency.symbol} to ${to}: ${hash}`);
const receipt = await waitForSafe(client, { hash, onStatus: (s) => console.log(`  ${s}`) });
console.log(`final (Safe) in block ${receipt.blockNumber}, gas used ${receipt.gasUsed}`);

const tx = await createExplorerClient({ chain }).tx(hash).catch(() => null);
if (tx) console.log(`explorer: status ${tx.status}, finality.safe ${tx.finality.safe}, ${chain.blockExplorers.default.url}/tx/${hash}`);
