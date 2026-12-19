import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import {
  WorkflowCostAttributionService,
  WorkflowCostAttributionError,
  WorkflowCostAttributionErrorCode,
  WorkflowTransactionInput,
  WorkflowCostReport,
  CostClassification,
  OperationCategory,
  createWorkflowCostAttributionService,
} from './workflow-cost-attribution';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

interface FixtureTransaction {
  hash: string;
  sourceAccount: string;
  feeCharged: string | number | undefined;
  successful: boolean;
  ledger?: number;
  createdAt?: string;
  operationCount?: number;
  operationTypes?: string[];
  soroban?: {
    resourceFee?: string | number;
    resourceUsage?: {
      cpuInstructions?: number;
      memoryBytes?: number;
      readBytes?: number;
      writeBytes?: number;
    };
    feeCharged?: string | number;
  };
  feeBump?: {
    feeAccount: string;
    feeCharged: string | number;
  };
}

const CLASSIC_TX_1: FixtureTransaction = {
  hash: 'a'.repeat(64),
  sourceAccount: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  feeCharged: '100',
  successful: true,
  ledger: 1000,
  createdAt: '2024-01-01T00:00:00Z',
  operationCount: 1,
  operationTypes: ['payment'],
};

const CLASSIC_TX_2: FixtureTransaction = {
  hash: 'b'.repeat(64),
  sourceAccount: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  feeCharged: '200',
  successful: true,
  ledger: 1001,
  createdAt: '2024-01-01T00:01:00Z',
  operationCount: 2,
  operationTypes: ['payment', 'manageOffer'],
};

const CLASSIC_TX_OTHER_ACCOUNT: FixtureTransaction = {
  hash: 'c'.repeat(64),
  sourceAccount: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  feeCharged: '300',
  successful: true,
  ledger: 1002,
  createdAt: '2024-01-01T00:02:00Z',
  operationCount: 1,
  operationTypes: ['createAccount'],
};

const FAILED_TX: FixtureTransaction = {
  hash: 'd'.repeat(64),
  sourceAccount: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  feeCharged: '150',
  successful: false,
  ledger: 1003,
  createdAt: '2024-01-01T00:03:00Z',
  operationCount: 1,
  operationTypes: ['payment'],
};

const SOROBAN_TX: FixtureTransaction = {
  hash: 'e'.repeat(64),
  sourceAccount: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
  feeCharged: '1000',
  successful: true,
  ledger: 1004,
  createdAt: '2024-01-01T00:04:00Z',
  operationCount: 1,
  operationTypes: ['invokeHostFunction'],
  soroban: {
    resourceFee: '750',
    feeCharged: '1000',
    resourceUsage: {
      cpuInstructions: 1_000_000,
      memoryBytes: 65_536,
      readBytes: 4_096,
      writeBytes: 2_048,
    },
  },
};

const SOROBAN_TX_NO_RESOURCE_FEE: FixtureTransaction = {
  hash: 'f'.repeat(64),
  sourceAccount: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
  feeCharged: '500',
  successful: true,
  ledger: 1005,
  createdAt: '2024-01-01T00:05:00Z',
  operationCount: 1,
  operationTypes: ['invokeHostFunction'],
  soroban: {
    resourceUsage: {
      cpuInstructions: 500_000,
      memoryBytes: 32_768,
    },
  },
};

const TX_MISSING_FEE: FixtureTransaction = {
  hash: '1'.repeat(64),
  sourceAccount: 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
  feeCharged: undefined,
  successful: true,
  ledger: 1006,
  createdAt: '2024-01-01T00:06:00Z',
  operationCount: 1,
  operationTypes: ['payment'],
};

const FEE_BUMP_TX: FixtureTransaction = {
  hash: '2'.repeat(64),
  sourceAccount: 'GEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE',
  feeCharged: '400',
  successful: true,
  ledger: 1007,
  createdAt: '2024-01-01T00:07:00Z',
  operationCount: 1,
  operationTypes: ['payment'],
  feeBump: {
    feeAccount: 'GFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
    feeCharged: '400',
  },
};

// ---------------------------------------------------------------------------
// Mock client
// ---------------------------------------------------------------------------

interface MockTransactionRecord {
  hash: string;
  source_account?: string;
  fee_charged?: string | number;
  successful?: boolean;
  ledger?: number;
  created_at?: string;
  operation_count?: number;
  operation_types?: string[];
  soroban?: {
    resource_fee?: string | number;
    fee_charged?: string | number;
    resource_usage?: {
      cpu_instructions?: number;
      memory_bytes?: number;
      read_bytes?: number;
      write_bytes?: number;
    };
  };
  fee_bump?: {
    fee_account: string;
    fee_charged: string | number;
  };
}

function toRecord(tx: FixtureTransaction): MockTransactionRecord {
  return {
    hash: tx.hash,
    source_account: tx.sourceAccount,
    fee_charged: tx.feeCharged,
    successful: tx.successful,
    ledger: tx.ledger,
    created_at: tx.createdAt,
    operation_count: tx.operationCount,
    operation_types: tx.operationTypes,
    soroban: tx.soroban
      ? {
          resource_fee: tx.soroban.resourceFee,
          fee_charged: tx.soroban.feeCharged,
          resource_usage: tx.soroban.resourceUsage
            ? {
                cpu_instructions: tx.soroban.resourceUsage.cpuInstructions,
                memory_bytes: tx.soroban.resourceUsage.memoryBytes,
                read_bytes: tx.soroban.resourceUsage.readBytes,
                write_bytes: tx.soroban.resourceUsage.writeBytes,
              }
            : undefined,
        }
      : undefined,
    fee_bump: tx.feeBump
      ? {
          fee_account: tx.feeBump.feeAccount,
          fee_charged: tx.feeBump.feeCharged,
        }
      : undefined,
  };
}

function createMockClient(records: MockTransactionRecord[]) {
  const byHash = new Map<string, MockTransactionRecord>();
  for (const record of records) {
    byHash.set(record.hash, record);
  }

  return {
    getTransaction: jest.fn(async (hash: string) => {
      const record = byHash.get(hash);
      if (!record) {
        return null;
      }
      return record;
    }),
    getTransactions: jest.fn(async (hashes: string[]) => {
      return hashes.map((hash) => byHash.get(hash) ?? null);
    }),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeInput(
  hash: string,
  extra: Partial<WorkflowTransactionInput> = {},
): WorkflowTransactionInput {
  return { hash, ...extra };
}

function findTransaction(report: WorkflowCostReport, hash: string) {
  return report.transactions.find((t) => t.hash === hash);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WorkflowCostAttributionService', () => {
  let service: WorkflowCostAttributionService;

  beforeEach(() => {
    service = createWorkflowCostAttributionService();
  });

  describe('multi-transaction workflows', () => {
    it('calculates aggregate recorded fees across multiple successful transactions', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(CLASSIC_TX_OTHER_ACCOUNT),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
            makeInput(CLASSIC_TX_OTHER_ACCOUNT.hash),
          ],
        },
        client,
      );

      expect(report.transactions).toHaveLength(3);
      expect(report.summary.transactionCount).toBe(3);
      expect(report.summary.aggregateRecordedFee).toBe('600');
      expect(report.summary.aggregateEstimatedFee).toBe('0');
      expect(report.summary.aggregateTotalFee).toBe('600');
      expect(report.summary.hasIncompleteData).toBe(false);
    });

    it('reports per-transaction recorded fees', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
          ],
        },
        client,
      );

      const tx1 = findTransaction(report, CLASSIC_TX_1.hash);
      const tx2 = findTransaction(report, CLASSIC_TX_2.hash);

      expect(tx1).toBeDefined();
      expect(tx2).toBeDefined();
      expect(tx1!.recordedFee).toBe('100');
      expect(tx2!.recordedFee).toBe('200');
      expect(tx1!.classification).toBe(CostClassification.RECORDED);
      expect(tx2!.classification).toBe(CostClassification.RECORDED);
    });

    it('preserves transaction ordering from the supplied workflow', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(CLASSIC_TX_OTHER_ACCOUNT),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_OTHER_ACCOUNT.hash),
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
          ],
        },
        client,
      );

      expect(report.transactions.map((t) => t.hash)).toEqual([
        CLASSIC_TX_OTHER_ACCOUNT.hash,
        CLASSIC_TX_1.hash,
        CLASSIC_TX_2.hash,
      ]);
    });

    it('handles an empty workflow', async () => {
      const client = createMockClient([]);

      const report = await service.analyze({ transactions: [] }, client);

      expect(report.transactions).toHaveLength(0);
      expect(report.summary.transactionCount).toBe(0);
      expect(report.summary.aggregateRecordedFee).toBe('0');
      expect(report.summary.aggregateTotalFee).toBe('0');
    });
  });

  describe('failed transactions with recorded fees', () => {
    it('includes fees from failed transactions in aggregate totals', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(FAILED_TX),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(FAILED_TX.hash),
          ],
        },
        client,
      );

      const failed = findTransaction(report, FAILED_TX.hash);
      expect(failed).toBeDefined();
      expect(failed!.successful).toBe(false);
      expect(failed!.recordedFee).toBe('150');
      expect(failed!.classification).toBe(CostClassification.RECORDED);

      expect(report.summary.aggregateRecordedFee).toBe('250');
      expect(report.summary.failedTransactionCount).toBe(1);
      expect(report.summary.successfulTransactionCount).toBe(1);
    });

    it('reports failed transactions separately in the summary', async () => {
      const client = createMockClient([toRecord(FAILED_TX)]);

      const report = await service.analyze(
        { transactions: [makeInput(FAILED_TX.hash)] },
        client,
      );

      expect(report.summary.failedTransactionCount).toBe(1);
      expect(report.summary.successfulTransactionCount).toBe(0);
      expect(report.summary.aggregateRecordedFee).toBe('150');
    });
  });

  describe('Soroban transactions with resource fee information', () => {
    it('includes Soroban resource fees when reliable data is available', async () => {
      const client = createMockClient([toRecord(SOROBAN_TX)]);

      const report = await service.analyze(
        { transactions: [makeInput(SOROBAN_TX.hash)] },
        client,
      );

      const tx = findTransaction(report, SOROBAN_TX.hash);
      expect(tx).toBeDefined();
      expect(tx!.isSoroban).toBe(true);
      expect(tx!.recordedFee).toBe('1000');
      expect(tx!.sorobanResourceFee).toBe('750');
      expect(tx!.sorobanResourceUsage).toEqual({
        cpuInstructions: 1_000_000,
        memoryBytes: 65_536,
        readBytes: 4_096,
        writeBytes: 2_048,
      });
      expect(tx!.classification).toBe(CostClassification.RECORDED);

      expect(report.summary.aggregateRecordedFee).toBe('1000');
      expect(report.summary.aggregateSorobanResourceFee).toBe('750');
      expect(report.summary.sorobanTransactionCount).toBe(1);
    });

    it('does not double-count resource fees into the aggregate transaction fee', async () => {
      const client = createMockClient([toRecord(SOROBAN_TX)]);

      const report = await service.analyze(
        { transactions: [makeInput(SOROBAN_TX.hash)] },
        client,
      );

      // feeCharged already includes the resource fee; aggregate must not add 750 again.
      expect(report.summary.aggregateRecordedFee).toBe('1000');
      expect(report.summary.aggregateTotalFee).toBe('1000');
    });

    it('reports Soroban resource usage without a resource fee as incomplete', async () => {
      const client = createMockClient([toRecord(SOROBAN_TX_NO_RESOURCE_FEE)]);

      const report = await service.analyze(
        { transactions: [makeInput(SOROBAN_TX_NO_RESOURCE_FEE.hash)] },
        client,
      );

      const tx = findTransaction(report, SOROBAN_TX_NO_RESOURCE_FEE.hash);
      expect(tx).toBeDefined();
      expect(tx!.isSoroban).toBe(true);
      expect(tx!.sorobanResourceFee).toBeUndefined();
      expect(tx!.sorobanResourceUsage).toEqual({
        cpuInstructions: 500_000,
        memoryBytes: 32_768,
        readBytes: undefined,
        writeBytes: undefined,
      });
      expect(tx!.warnings).toEqual(
        expect.arrayContaining([expect.stringMatching(/resource fee/i)]),
      );
      expect(report.summary.hasIncompleteData).toBe(true);
    });
  });

  describe('mixed classic and Soroban workflows', () => {
    it('aggregates classic and Soroban costs together', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(SOROBAN_TX),
        toRecord(CLASSIC_TX_2),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(SOROBAN_TX.hash),
            makeInput(CLASSIC_TX_2.hash),
          ],
        },
        client,
      );

      expect(report.summary.transactionCount).toBe(3);
      expect(report.summary.sorobanTransactionCount).toBe(1);
      expect(report.summary.classicTransactionCount).toBe(2);
      expect(report.summary.aggregateRecordedFee).toBe('1300');
      expect(report.summary.aggregateSorobanResourceFee).toBe('750');
      expect(report.summary.aggregateTotalFee).toBe('1300');
    });

    it('groups mixed workflow costs by source account', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(SOROBAN_TX),
        toRecord(CLASSIC_TX_OTHER_ACCOUNT),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(SOROBAN_TX.hash),
            makeInput(CLASSIC_TX_OTHER_ACCOUNT.hash),
          ],
        },
        client,
      );

      const byAccount = new Map(
        report.bySourceAccount.map((entry) => [entry.sourceAccount, entry]),
      );

      expect(byAccount.get(CLASSIC_TX_1.sourceAccount)!.recordedFee).toBe('100');
      expect(byAccount.get(SOROBAN_TX.sourceAccount)!.recordedFee).toBe('1000');
      expect(
        byAccount.get(CLASSIC_TX_OTHER_ACCOUNT.sourceAccount)!.recordedFee,
      ).toBe('300');
      expect(report.bySourceAccount).toHaveLength(3);
    });
  });

  describe('duplicate transaction records', () => {
    it('does not inflate totals when the same hash is supplied twice', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_1)]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_1.hash),
          ],
        },
        client,
      );

      expect(report.transactions).toHaveLength(1);
      expect(report.summary.transactionCount).toBe(1);
      expect(report.summary.aggregateRecordedFee).toBe('100');
      expect(report.summary.duplicateCount).toBe(1);
    });

    it('deduplicates repeated hashes across a larger workflow', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
            makeInput(CLASSIC_TX_1.hash),
          ],
        },
        client,
      );

      expect(report.transactions).toHaveLength(2);
      expect(report.summary.aggregateRecordedFee).toBe('300');
      expect(report.summary.duplicateCount).toBe(3);
    });

    it('deduplicates when full transaction records are supplied inline', async () => {
      const client = createMockClient([]);

      const inlineRecord = toRecord(CLASSIC_TX_1);

      const report = await service.analyze(
        {
          transactions: [
            { hash: CLASSIC_TX_1.hash, record: inlineRecord },
            { hash: CLASSIC_TX_1.hash, record: inlineRecord },
          ],
        },
        client,
      );

      expect(report.transactions).toHaveLength(1);
      expect(report.summary.aggregateRecordedFee).toBe('100');
      expect(report.summary.duplicateCount).toBe(1);
    });
  });

  describe('incomplete fee and resource usage information', () => {
    it('reports missing fee information without treating it as zero', async () => {
      const client = createMockClient([toRecord(TX_MISSING_FEE)]);

      const report = await service.analyze(
        { transactions: [makeInput(TX_MISSING_FEE.hash)] },
        client,
      );

      const tx = findTransaction(report, TX_MISSING_FEE.hash);
      expect(tx).toBeDefined();
      expect(tx!.recordedFee).toBeUndefined();
      expect(tx!.classification).toBe(CostClassification.UNKNOWN);
      expect(tx!.warnings).toEqual(
        expect.arrayContaining([expect.stringMatching(/fee/i)]),
      );

      expect(report.summary.hasIncompleteData).toBe(true);
      expect(report.summary.missingFeeTransactionCount).toBe(1);
      expect(report.summary.aggregateRecordedFee).toBe('0');
      expect(report.summary.unknownFeeTransactionCount).toBe(1);
    });

    it('reports transactions that could not be retrieved', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_1)]);
      const missingHash = '9'.repeat(64);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(missingHash),
          ],
        },
        client,
      );

      const missing = findTransaction(report, missingHash);
      expect(missing).toBeDefined();
      expect(missing!.classification).toBe(CostClassification.UNKNOWN);
      expect(missing!.recordedFee).toBeUndefined();
      expect(missing!.warnings).toEqual(
        expect.arrayContaining([expect.stringMatching(/not found|missing/i)]),
      );

      expect(report.summary.missingTransactionCount).toBe(1);
      expect(report.summary.hasIncompleteData).toBe(true);
      expect(report.summary.aggregateRecordedFee).toBe('100');
    });

    it('keeps known costs intact when other transactions have incomplete data', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(TX_MISSING_FEE),
        toRecord(CLASSIC_TX_2),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(TX_MISSING_FEE.hash),
            makeInput(CLASSIC_TX_2.hash),
          ],
        },
        client,
      );

      expect(report.summary.aggregateRecordedFee).toBe('300');
      expect(report.summary.hasIncompleteData).toBe(true);
      expect(report.summary.missingFeeTransactionCount).toBe(1);
    });
  });

  describe('grouping by transaction and source account', () => {
    it('groups costs by source account with transaction counts', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(CLASSIC_TX_OTHER_ACCOUNT),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
            makeInput(CLASSIC_TX_OTHER_ACCOUNT.hash),
          ],
        },
        client,
      );

      const byAccount = new Map(
        report.bySourceAccount.map((entry) => [entry.sourceAccount, entry]),
      );

      const accountA = byAccount.get(CLASSIC_TX_1.sourceAccount)!;
      expect(accountA.transactionCount).toBe(2);
      expect(accountA.recordedFee).toBe('300');
      expect(accountA.transactionHashes).toEqual([
        CLASSIC_TX_1.hash,
        CLASSIC_TX_2.hash,
      ]);

      const accountB = byAccount.get(CLASSIC_TX_OTHER_ACCOUNT.sourceAccount)!;
      expect(accountB.transactionCount).toBe(1);
      expect(accountB.recordedFee).toBe('300');
    });

    it('attributes fee-bump fees to the fee account', async () => {
      const client = createMockClient([toRecord(FEE_BUMP_TX)]);

      const report = await service.analyze(
        { transactions: [makeInput(FEE_BUMP_TX.hash)] },
        client,
      );

      const tx = findTransaction(report, FEE_BUMP_TX.hash);
      expect(tx).toBeDefined();
      expect(tx!.feeBumpAccount).toBe(FEE_BUMP_TX.feeBump!.feeAccount);

      const byAccount = new Map(
        report.bySourceAccount.map((entry) => [entry.sourceAccount, entry]),
      );
      expect(byAccount.has(FEE_BUMP_TX.feeBump!.feeAccount)).toBe(true);
      expect(
        byAccount.get(FEE_BUMP_TX.feeBump!.feeAccount)!.recordedFee,
      ).toBe('400');
    });

    it('groups costs by operation category without claiming operation-level attribution', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(SOROBAN_TX),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
            makeInput(SOROBAN_TX.hash),
          ],
        },
        client,
      );

      expect(report.byOperationCategory.length).toBeGreaterThan(0);
      for (const entry of report.byOperationCategory) {
        expect(entry.attributionLevel).toBe('transaction');
        expect(entry.operationCount).toBeGreaterThan(0);
      }

      const paymentEntry = report.byOperationCategory.find(
        (entry) => entry.category === OperationCategory.PAYMENT,
      );
      expect(paymentEntry).toBeDefined();
      expect(paymentEntry!.attributionLevel).toBe('transaction');
    });

    it('does not claim operation-level attribution when only transaction-level fees exist', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_2)]);

      const report = await service.analyze(
        { transactions: [makeInput(CLASSIC_TX_2.hash)] },
        client,
      );

      const tx = findTransaction(report, CLASSIC_TX_2.hash);
      expect(tx).toBeDefined();
      expect(tx!.operationCount).toBe(2);
      expect(tx!.operationLevelAttributionAvailable).toBe(false);
      expect(tx!.operationCosts).toBeUndefined();
      expect(report.summary.operationLevelAttributionAvailable).toBe(false);
    });
  });

  describe('optional workflow stage grouping', () => {
    it('reflects developer-defined stage labels in the report', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(CLASSIC_TX_OTHER_ACCOUNT),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash, { stage: 'setup' }),
            makeInput(CLASSIC_TX_2.hash, { stage: 'execution' }),
            makeInput(CLASSIC_TX_OTHER_ACCOUNT.hash, { stage: 'settlement' }),
          ],
        },
        client,
      );

      expect(findTransaction(report, CLASSIC_TX_1.hash)!.stage).toBe('setup');
      expect(findTransaction(report, CLASSIC_TX_2.hash)!.stage).toBe(
        'execution',
      );
      expect(
        findTransaction(report, CLASSIC_TX_OTHER_ACCOUNT.hash)!.stage,
      ).toBe('settlement');

      const byStage = new Map(
        report.byStage.map((entry) => [entry.stage, entry]),
      );
      expect(byStage.get('setup')!.recordedFee).toBe('100');
      expect(byStage.get('execution')!.recordedFee).toBe('200');
      expect(byStage.get('settlement')!.recordedFee).toBe('300');
    });

    it('aggregates multiple transactions within the same stage', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash, { stage: 'execution' }),
            makeInput(CLASSIC_TX_2.hash, { stage: 'execution' }),
          ],
        },
        client,
      );

      expect(report.byStage).toHaveLength(1);
      expect(report.byStage[0].stage).toBe('execution');
      expect(report.byStage[0].transactionCount).toBe(2);
      expect(report.byStage[0].recordedFee).toBe('300');
    });

    it('handles workflows where only some transactions have stage labels', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash, { stage: 'setup' }),
            makeInput(CLASSIC_TX_2.hash),
          ],
        },
        client,
      );

      expect(findTransaction(report, CLASSIC_TX_1.hash)!.stage).toBe('setup');
      expect(findTransaction(report, CLASSIC_TX_2.hash)!.stage).toBeUndefined();

      const byStage = new Map(
        report.byStage.map((entry) => [entry.stage, entry]),
      );
      expect(byStage.get('setup')!.recordedFee).toBe('100');
      expect(byStage.get('unassigned')!.recordedFee).toBe('200');
    });

    it('omits stage grouping when no stage labels are supplied', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_1)]);

      const report = await service.analyze(
        { transactions: [makeInput(CLASSIC_TX_1.hash)] },
        client,
      );

      expect(report.byStage).toHaveLength(0);
    });
  });

  describe('estimated versus recorded cost classification', () => {
    it('classifies recorded fees as RECORDED', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_1)]);

      const report = await service.analyze(
        { transactions: [makeInput(CLASSIC_TX_1.hash)] },
        client,
      );

      expect(findTransaction(report, CLASSIC_TX_1.hash)!.classification).toBe(
        CostClassification.RECORDED,
      );
      expect(report.summary.aggregateEstimatedFee).toBe('0');
    });

    it('classifies estimated fees as ESTIMATED and separates them from recorded totals', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_1)]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            {
              hash: '3'.repeat(64),
              estimatedFee: '250',
              sourceAccount: CLASSIC_TX_1.sourceAccount,
            },
          ],
        },
        client,
      );

      const estimated = findTransaction(report, '3'.repeat(64));
      expect(estimated).toBeDefined();
      expect(estimated!.classification).toBe(CostClassification.ESTIMATED);
      expect(estimated!.estimatedFee).toBe('250');
      expect(estimated!.recordedFee).toBeUndefined();

      expect(report.summary.aggregateRecordedFee).toBe('100');
      expect(report.summary.aggregateEstimatedFee).toBe('250');
      expect(report.summary.aggregateTotalFee).toBe('350');
      expect(report.summary.estimatedTransactionCount).toBe(1);
    });

    it('prefers recorded fees over estimates when both are available', async () => {
      const client = createMockClient([toRecord(CLASSIC_TX_1)]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash, { estimatedFee: '999' }),
          ],
        },
        client,
      );

      const tx = findTransaction(report, CLASSIC_TX_1.hash);
      expect(tx!.classification).toBe(CostClassification.RECORDED);
      expect(tx!.recordedFee).toBe('100');
      expect(report.summary.aggregateRecordedFee).toBe('100');
      expect(report.summary.aggregateEstimatedFee).toBe('0');
    });

    it('marks transactions with neither recorded nor estimated fees as UNKNOWN', async () => {
      const client = createMockClient([toRecord(TX_MISSING_FEE)]);

      const report = await service.analyze(
        { transactions: [makeInput(TX_MISSING_FEE.hash)] },
        client,
      );

      expect(
        findTransaction(report, TX_MISSING_FEE.hash)!.classification,
      ).toBe(CostClassification.UNKNOWN);
      expect(report.summary.unknownFeeTransactionCount).toBe(1);
    });
  });

  describe('aggregate totals against known fixtures', () => {
    it('matches expected totals for a full mixed workflow fixture', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(CLASSIC_TX_OTHER_ACCOUNT),
        toRecord(FAILED_TX),
        toRecord(SOROBAN_TX),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash, { stage: 'setup' }),
            makeInput(CLASSIC_TX_2.hash, { stage: 'execution' }),
            makeInput(CLASSIC_TX_OTHER_ACCOUNT.hash, { stage: 'execution' }),
            makeInput(FAILED_TX.hash, { stage: 'execution' }),
            makeInput(SOROBAN_TX.hash, { stage: 'settlement' }),
          ],
        },
        client,
      );

      // 100 + 200 + 300 + 150 + 1000 = 1750
      expect(report.summary.aggregateRecordedFee).toBe('1750');
      expect(report.summary.aggregateSorobanResourceFee).toBe('750');
      expect(report.summary.aggregateTotalFee).toBe('1750');
      expect(report.summary.transactionCount).toBe(5);
      expect(report.summary.successfulTransactionCount).toBe(4);
      expect(report.summary.failedTransactionCount).toBe(1);
      expect(report.summary.sorobanTransactionCount).toBe(1);
      expect(report.summary.classicTransactionCount).toBe(4);
      expect(report.summary.hasIncompleteData).toBe(false);

      const byStage = new Map(
        report.byStage.map((entry) => [entry.stage, entry]),
      );
      expect(byStage.get('setup')!.recordedFee).toBe('100');
      expect(byStage.get('execution')!.recordedFee).toBe('650');
      expect(byStage.get('settlement')!.recordedFee).toBe('1000');
    });

    it('matches expected totals when duplicates and missing data are present', async () => {
      const client = createMockClient([
        toRecord(CLASSIC_TX_1),
        toRecord(CLASSIC_TX_2),
        toRecord(TX_MISSING_FEE),
      ]);

      const report = await service.analyze(
        {
          transactions: [
            makeInput(CLASSIC_TX_1.hash),
            makeInput(CLASSIC_TX_2.hash),
            makeInput(CLASSIC_TX_1.hash),
            makeInput(TX_MISSING_FEE.hash),
          ],
        },
        client,
      );

      expect(report.summary.transactionCount).toBe(3);
      expect(report.summary.duplicateCount).toBe(1);
      expect(report.summary.aggregateRecord