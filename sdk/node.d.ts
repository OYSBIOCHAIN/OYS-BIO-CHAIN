import type { Account } from 'viem';
import type { ExplorerClient } from './index.js';

export * from './index.js';

/** Reads a Foundry or Hardhat build-info folder and returns what the explorer needs to verify the contract ("src/Token.sol:Token"). */
export declare function findBuildInfo(opts: { buildInfoDir: string; contract: string }): { standardJson: object; compilerVersion: string | null; release: string | null; contractName: string };
/** Signs in to the explorer with the account (no transaction) and verifies the contract's source. An exact match already there counts as done. */
export declare function verifyContract(opts: { explorer: ExplorerClient; account: Account; address: string; contract: string; buildInfoDir?: string; standardJson?: object; compilerVersion?: string }): Promise<any>;
