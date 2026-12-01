// @oysbio/sdk/multisend: the logic of the explorer's Multi-Send page (OysBioMultiSender).
type Hex = `0x${string}`;
export interface Row { address: string; amount?: string; value?: bigint; line?: number; [k: string]: unknown }
export interface Call { to: Hex; value: bigint; data: Hex; [k: string]: unknown }

export declare const MULTISEND_ABI: readonly any[];
export declare const ZERO: Hex;
export declare const CSV_TEMPLATE: string;
/** Parses "address,amount" lines (CSV or pasted text). */
export declare function parseList(text: string): any;
export declare function checkRows(rows: Row[], opts: { mode: string; decimals: number; equalAmount?: string; contract?: string; token?: string; sender?: string; allowDuplicates?: boolean }): any;
export declare function toUnits(text: string, decimals: number): { value: bigint | null; error: string | null };
export declare function mergeDuplicates(rows: Row[], opts: { mode: string; decimals: number }): Row[];
export declare function toCsv(rows: Row[], decimals: number): string;
export declare function batchIdOf(jobId: string, index: number): Hex;
export declare function callFor(args: { native: boolean; mode: string; token?: string; rows: Row[]; start: number; end: number; batchId: Hex }): any;
/** Splits the list into transactions by real gas (estimate is called with a row count). */
export declare function planBatches(args: { count: number; estimate: (n: number) => Promise<bigint>; blockGasLimit: bigint | number; maxBlockShare?: number; headroom?: number; onProgress?: (p: unknown) => void }): Promise<any[]>;
export declare function explainRevert(data: Hex | undefined | null): { name: string | null; args: unknown[]; message: string };
export declare function checkReceipt(receipt: unknown, opts: { contract: string; batchId: Hex; sender: string; token?: string; count: number; total: bigint }): { ok: boolean; reason?: string; [k: string]: unknown };
