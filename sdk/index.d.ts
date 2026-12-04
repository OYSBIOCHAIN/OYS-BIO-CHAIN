import type { Account, Chain, PublicClient, TransactionReceipt, EIP1193Provider } from 'viem';

export type OysbioNetwork = 'mainnet' | 'testnet';
export interface NetworkInfo {
  id: number; name: string; symbol: string; currencyName: string; testnet: boolean;
  rpcUrl: string; rpcUrls: string[]; wsUrl: string; explorerUrl: string; explorerPath: string;
  /** Multicall3 at the canonical address, with the block it was deployed in. */
  multicall3: { address: `0x${string}`; blockCreated: number };
}
export declare const NETWORKS: Record<OysbioNetwork, NetworkInfo>;
export declare const BLOCK_TIME_SECONDS: number;
/** The default compile target ("paris": London rules). */
export declare const EVM_VERSION: 'paris';
/** Compile targets whose contracts run on OysBio: since the A3 upgrade the chain also runs PUSH0, MCOPY and TLOAD/TSTORE (no blobs). */
export declare const EVM_VERSIONS: readonly ['paris', 'shanghai', 'cancun'];
export declare function networkOf(chainOrName: OysbioNetwork | Chain | number): NetworkInfo & { key: OysbioNetwork };
/**
 * A viem chain for an OysBio network. Defaults: the public RPC, WebSocket and explorer.
 * explorerUrl is the root of an explorer you run (one explorer serves the testnet under /testnet); explorerPath overrides the path added to it.
 */
export declare function oysbioChain(network: OysbioNetwork, opts?: { rpcUrl?: string; wsUrl?: string; explorerUrl?: string; explorerPath?: string }): Chain;
export declare const oysbio: Chain;
export declare const oysbioTestnet: Chain;

export declare class ExplorerError extends Error {
  status: number;
  body: unknown;
}
export interface ExplorerClient {
  apiUrl: string;
  /** Server-Sent Events stream: `block`, `reorg` and `safe-reorg` events. */
  liveUrl: string;
  request(path: string, opts?: { method?: string; body?: unknown; query?: Record<string, unknown> }): Promise<any>;

  stats(): Promise<any>;
  health(opts?: { strict?: boolean }): Promise<any>;
  /** Network status: measured head, block time, TPS, validators, peers, latency, Safe block, reorgs, RPC availability. */
  status(): Promise<any>;
  /** Governance: queued, executed and cancelled timelock operations, voting history (signers recovered on chain), timelock roles, emergency pause, treasury balances. */
  governance(): Promise<any>;
  /** Treasury transaction history, 25 per page, newest first. */
  treasury(opts?: { page?: number }): Promise<any>;
  charts(): Promise<any>;
  validators(): Promise<any>;
  validatorPerformance(opts?: { window?: '1h' | '24h' | '7d' }): Promise<any>;
  validatorVotes(opts?: { page?: number }): Promise<any>;
  /** Networks served by the explorer and their paths. */
  networks(): Promise<any>;

  blocks(opts?: { page?: number; limit?: number; before?: number }): Promise<any>;
  block(id: number | string): Promise<any>;
  txs(opts?: { page?: number; limit?: number }): Promise<any>;
  tx(hash: string): Promise<any>;
  pending(): Promise<any>;

  address(address: string, opts?: { tab?: 'txs' | 'internal' | 'transfers' | 'holdings' | 'code'; page?: number }): Promise<any>;
  accounts(opts?: { page?: number }): Promise<any>;
  tokens(): Promise<any>;
  token(address: string, opts?: { tab?: 'transfers' | 'holders'; page?: number }): Promise<any>;
  search(q: string): Promise<{ type: string; id: string }>;
  /** NFT metadata and picture (ERC-721 tokenURI or ERC-1155 uri). */
  nft(contract: string, tokenId: string | number | bigint): Promise<any>;

  contracts(opts?: { page?: number }): Promise<any>;
  contract(address: string): Promise<any>;
  call(args: { to: string; data: string; from?: string }): Promise<{ result?: string; error?: string }>;
  solcVersions(): Promise<any>;

  multisend(opts?: { address?: string }): Promise<any>;
  multisig(): Promise<any>;
  safes(owner: string): Promise<any>;
  safe(address: string): Promise<any>;
  proposeSafeTx(args: { safe: string; tx: Record<string, unknown>; signature: string; note?: string }): Promise<any>;
  signSafeTx(args: { safeTxHash: string; signature: string }): Promise<any>;

  faucet(): Promise<any>;
  requestFaucet(address: string): Promise<{ ok: boolean; txHash: string; amount: string; token?: unknown }>;

  /** Private transactions (testnet). */
  privacy(): Promise<any>;
  privacyEvents(): Promise<any>;
  privacySet(): Promise<any>;
  privacyRelay(args: { withdrawal: { processooor: string; data: string }; proof: unknown; scope: string | bigint }): Promise<any>;

  /** Mining (testnet). */
  mining(): Promise<any>;
  miningRecent(): Promise<any>;
  miningAddress(address: string): Promise<any>;
  miningSubmit(args: { epoch: number | string | bigint; beneficiary: string; feeRecipient: string; feeBps: number; nonce: string | bigint }): Promise<any>;
  /** Validator staking (testnet). */
  staking(): Promise<any>;
  stakingOperator(address: string): Promise<any>;

  /** OysBio DeFi: pools, tokens, trades, candles, balances; NFT market. */
  swap(): Promise<any>;
  swapTrades(opts?: { pair?: string; limit?: number }): Promise<any>;
  swapCandles(opts?: { pair?: string; interval?: 300 | 900 | 3600 | 14400 | 86400; limit?: number }): Promise<any>;
  swapAccount(address: string): Promise<any>;
  market(): Promise<any>;
  marketHeld(address: string): Promise<any>;

  /** Bridge and OysBio Intents (testnet). */
  bridge(): Promise<any>;
  bridgeMessage(id: string): Promise<any>;
  bridgeAccount(address: string): Promise<any>;
  intents(): Promise<any>;
  intentsQuote(ask: { tokenIn: string; amountIn: string | bigint; tokenOut: string; action: 'pay' | 'bridge' | 'shield'; recipient?: string; refundTo: string; precommitment?: string | bigint; slippageBps?: number; dry?: boolean }): Promise<any>;
  intentsStatus(depositAddress: string): Promise<any>;
  intentsDepositTx(args: { depositAddress: string; txHash: string; chain: 'oysbio' | 'remote' }): Promise<any>;

  /** Sign-In with Ethereum (EIP-4361) with any key: needed for verify. Sends no transaction. */
  signIn(account: Account): Promise<{ address: string }>;
  signOut(): Promise<{ ok: boolean }>;
  me(): Promise<{ address: string | null }>;
  verify(args: { address: string; compilerVersion: string; contractName: string; standardJson: object | string }): Promise<any>;
}
export declare function createExplorerClient(opts: { chain?: Chain; apiUrl?: string; fetch?: typeof fetch; /** Explorer API key (X-API-Key). Defaults to OYSBIO_API_KEY. */ apiKey?: string }): ExplorerClient;

export declare function getSafeBlock(client: PublicClient): Promise<{ number: bigint; hash: `0x${string}`; timestamp: bigint } | null>;
export declare function isSafe(client: PublicClient, receipt: TransactionReceipt): Promise<boolean>;
export declare function waitForSafe(client: PublicClient, opts: { hash: `0x${string}`; timeout?: number; pollingInterval?: number; onStatus?: (s: 'included' | 'safe') => void }): Promise<TransactionReceipt>;

export declare function addChainParams(chain: Chain, opts?: { iconUrls?: string[] }): Record<string, unknown>;
/** Switches the wallet to the chain, adding it first when the wallet does not know it; connects first when the wallet asks for that (code 4100). */
export declare function addOrSwitchChain(provider: EIP1193Provider, chain: Chain, opts?: { iconUrls?: string[] }): Promise<'switched' | 'added'>;
export declare function watchToken(provider: EIP1193Provider, token: { address: string; symbol: string; decimals: number; image?: string }): Promise<boolean>;
