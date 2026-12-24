/**
 * Workflow Cost Attribution Service
 *
 * ISSUE-379: Add Stellar Transaction Cost Attribution Across Workflow Steps
 *
 * This service aggregates network costs (transaction fees and, where reliably
 * available, Soroban resource fees) across a collection of related transactions
 * that together form an application workflow.
 *
 * Design notes / attribution limitations:
 *  - Stellar records fees at the *transaction* level. Operation-level fee
 *    attribution is NOT claimed unless the underlying data explicitly provides
 *    it. When only transaction-level fee data exists, costs are attributed to
 *    the transaction (and its source account) only.
 *  - Soroban resource fees are only included when the retrieved record exposes
 *    reliable resource fee information. Otherwise they are reported as missing.
 *  - Recorded (actual) costs are always distinguished from estimated costs.
 *  - Missing information is reported explicitly and is never silently treated
 *    as zero.
 *  - Duplicate transaction records (by hash) are deduplicated so totals are not
 *    inflated.
 *  - All operations are read-only.
 */

import { Horizon, SorobanRpc } from '@stellar/stellar-sdk';

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

export type CostClassification = 'recorded' | 'estimated' | 'unknown';

export type OperationCategory =
  | 'payment'
  | 'create_account'
  | 'account_merge'
  | 'path_payment'
  | 'manage_offer'
  | 'change_trust'
  | 'allow_trust'
  | 'set_options'
  | 'set_trust_line_flags'
  | 'bump_sequence'
  | 'manage_data'
  | 'claimable_balance'
  | 'sponsorship'
  | 'invoke_host_function'
  | 'extend_footprint_ttl'
  | 'restore_footprint'
  | 'other';

export interface WorkflowTransactionInput {
  /** Transaction hash. Required for deduplication and retrieval. */
  hash: string;
  /** Optional developer-defined workflow stage label (e.g. "funding", "swap"). */
  stage?: string;
  /** Optional human-readable label for the step. */
  label?: string;
}

export interface WorkflowCostAttributionOptions {
  /** Horizon server instance (or URL) used to retrieve transaction records. */
  horizon?: Horizon.Server | string;
  /** Soroban RPC server instance (or URL) used to retrieve resource usage. */
  sorobanRpc?: SorobanRpc.Server | string;
  /** Optional network passphrase (informational). */
  networkPassphrase?: string;
  /**
   * Optional pre-fetched transaction records keyed by hash. When supplied,
   * these are used instead of querying Horizon for the matching hash.
   */
  transactionRecords?: Record<string, any>;
  /**
   * Optional pre-fetched Soroban resource usage keyed by hash. When supplied,
   * these are used instead of querying the Soroban RPC for the matching hash.
   */
  sorobanResourceUsage?: Record<string, SorobanResourceUsage>;
  /**
   * Optional fee estimates keyed by hash. Estimates are reported separately
   * from recorded costs and are never merged into recorded totals.
   */
  feeEstimates?: Record<string, number>;
}

export interface SorobanResourceUsage {
  /** Total resource fee charged (in stroops) if reliably known. */
  resourceFee?: number;
  /** CPU instructions consumed, if available. */
  cpuInstructions?: number;
  /** Memory bytes consumed, if available. */
  memoryBytes?: number;
  /** Whether the resource fee value is recorded or estimated. */
  classification?: CostClassification;
  /** Source of the resource usage data. */
  source?: string;
}

export interface MissingInformation {
  hash: string;
  field: string;
  reason: string;
}

export interface TransactionCostBreakdown {
  hash: string;
  stage?: string;
  label?: string;
  sourceAccount?: string;
  successful?: boolean;
  operationCount?: number;
  operationCategories: OperationCategory[];
  /** Recorded transaction fee in stroops, if known. */
  recordedTransactionFee?: number;
  /** Recorded Soroban resource fee in stroops, if reliably known. */
  recordedSorobanResourceFee?: number;
  /** Estimated total fee in stroops, if an estimate was supplied. */
  estimatedFee?: number;
  /** Classification of the transaction-level fee. */
  feeClassification: CostClassification;
  /** Classification of the Soroban resource fee. */
  sorobanClassification: CostClassification;
  /** Total recorded cost for this transaction (transaction + soroban), if known. */
  recordedTotal?: number;
  /** Total estimated cost for this transaction, if known. */
  estimatedTotal?: number;
  /** Whether operation-level attribution is available for this transaction. */
  operationLevelAttributionAvailable: boolean;
  /** Missing information for this transaction. */
  missing: MissingInformation[];
}

export interface SourceAccountCostSummary {
  sourceAccount: string;
  transactionCount: number;
  recordedTransactionFees: number;
  recordedSorobanResourceFees: number;
  recordedTotal: number;
  estimatedTotal: number;
  hasMissingInformation: boolean;
}

export interface StageCostSummary {
  stage: string;
  transactionCount: number;
  recordedTransactionFees: number;
  recordedSorobanResourceFees: number;
  recordedTotal: number;
  estimatedTotal: number;
  hasMissingInformation: boolean;
}

export interface OperationCategoryCostSummary {
  category: OperationCategory;
  operationCount: number;
  transactionCount: number;
  /**
   * Recorded fees are attributed at transaction level only. This value is the
   * sum of transaction fees for transactions containing this category, and is
   * NOT an operation-level attribution.
   */
  recordedTransactionFeesOfContainingTransactions: number;
  operationLevelAttributionAvailable: boolean;
}

export interface WorkflowCostAttributionReport {
  workflowTransactionCount: number;
  uniqueTransactionCount: number;
  duplicateHashes: string[];
  transactions: TransactionCostBreakdown[];
  bySourceAccount: SourceAccountCostSummary[];
  byStage: StageCostSummary[];
  byOperationCategory: OperationCategoryCostSummary[];
  aggregate: {
    recordedTransactionFees: number;
    recordedSorobanResourceFees: number;
    recordedTotal: number;
    estimatedTotal: number;
    transactionsWithRecordedFees: number;
    transactionsWithMissingFees: number;
    transactionsWithSorobanResourceFees: number;
    transactionsWithMissingSorobanResourceFees: number;
  };
  missingInformation: MissingInformation[];
  limitations: string[];
}

/* -------------------------------------------------------------------------- */
/*                              Helper utilities                              */
/* -------------------------------------------------------------------------- */

const STROOPS_PER_XLM = 10_000_000;

function toStroops(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function categorizeOperation(op: any): OperationCategory {
  const type = String(op?.type ?? op?.type_i ?? '').toLowerCase();
  const typeName = String(op?.type ?? '').toLowerCase();

  const map: Record<string, OperationCategory> = {
    payment: 'payment',
    create_account: 'create_account',
    account_merge: 'account_merge',
    path_payment_strict_receive: 'path_payment',
    path_payment_strict_send: 'path_payment',
    path_payment: 'path_payment',
    manage_sell_offer: 'manage_offer',
    manage_buy_offer: 'manage_offer',
    manage_offer: 'manage_offer',
    create_passive_sell_offer: 'manage_offer',
    change_trust: 'change_trust',
    allow_trust: 'allow_trust',
    set_options: 'set_options',
    set_trust_line_flags: 'set_trust_line_flags',
    bump_sequence: 'bump_sequence',
    manage_data: 'manage_data',
    create_claimable_balance: 'claimable_balance',
    claim_claimable_balance: 'claimable_balance',
    begin_sponsoring_future_reserves: 'sponsorship',
    end_sponsoring_future_reserves: 'sponsorship',
    revoke_sponsorship: 'sponsorship',
    invoke_host_function: 'invoke_host_function',
    extend_footprint_ttl: 'extend_footprint_ttl',
    restore_footprint: 'restore_footprint',
  };

  if (map[typeName]) return map[typeName];
  if (map[type]) return map[type];

  // Fallback: numeric type codes used by Horizon.
  const numericMap: Record<string, OperationCategory> = {
    '0': 'create_account',
    '1': 'payment',
    '2': 'path_payment',
    '3': 'manage_offer',
    '4': 'create_passive_sell_offer' as any,
    '5': 'set_options',
    '6': 'change_trust',
    '7': 'allow_trust',
    '8': 'account_merge',
    '9': 'manage_data',
    '10': 'bump_sequence',
    '11': 'manage_offer',
    '12': 'manage_offer',
    '13': 'path_payment',
    '14': 'claimable_balance',
    '15': 'claimable_balance',
    '16': 'sponsorship',
    '17': 'sponsorship',
    '18': 'sponsorship',
    '19': 'invoke_host_function',
    '20': 'extend_footprint_ttl',
    '21': 'restore_footprint',
  };
  if (numericMap[type]) return numericMap[type];

  return 'other';
}

function resolveHorizon(horizon?: Horizon.Server | string): Horizon.Server | undefined {
  if (!horizon) return undefined;
  if (typeof horizon === 'string') return new Horizon.Server(horizon);
  return horizon;
}

function resolveSorobanRpc(
  rpc?: SorobanRpc.Server | string,
): SorobanRpc.Server | undefined {
  if (!rpc) return undefined;
  if (typeof rpc === 'string') return new SorobanRpc.Server(rpc);
  return rpc;
}

/* -------------------------------------------------------------------------- */
/*                              Service class                                 */
/* -------------------------------------------------------------------------- */

export class WorkflowCostAttributionService {
  private readonly horizon?: Horizon.Server;
  private readonly sorobanRpc?: SorobanRpc.Server;

  constructor(options: WorkflowCostAttributionOptions = {}) {
    this.horizon = resolveHorizon(options.horizon);
    this.sorobanRpc = resolveSorobanRpc(options.sorobanRpc);
  }

  /**
   * Analyze a collection of transactions as a single workflow and produce a
   * cost attribution report.
   */
  async analyzeWorkflow(
    inputs: Array<string | WorkflowTransactionInput>,
    options: WorkflowCostAttributionOptions = {},
  ): Promise<WorkflowCostAttributionReport> {
    const horizon = resolveHorizon(options.horizon) ?? this.horizon;
    const sorobanRpc = resolveSorobanRpc(options.sorobanRpc) ?? this.sorobanRpc;

    const normalizedInputs: WorkflowTransactionInput[] = inputs.map((input) =>
      typeof input === 'string' ? { hash: input } : input,
    );

    // Deduplicate by hash while preserving first-seen metadata (stage/label).
    const seen = new Set<string>();
    const duplicateHashes: string[] = [];
    const uniqueInputs: WorkflowTransactionInput[] = [];

    for (const input of normalizedInputs) {
      if (!input.hash) continue;
      if (seen.has(input.hash)) {
        duplicateHashes.push(input.hash);
        continue;
      }
      seen.add(input.hash);
      uniqueInputs.push(input);
    }

    const transactions: TransactionCostBreakdown[] = [];
    const allMissing: MissingInformation[] = [];

    for (const input of uniqueInputs) {
      const breakdown = await this.analyzeTransaction(input, {
        horizon,
        sorobanRpc,
        transactionRecords: options.transactionRecords,
        sorobanResourceUsage: options.sorobanResourceUsage,
        feeEstimates: options.feeEstimates,
      });
      transactions.push(breakdown);
      allMissing.push(...breakdown.missing);
    }

    const bySourceAccount = this.aggregateBySourceAccount(transactions);
    const byStage = this.aggregateByStage(transactions);
    const byOperationCategory = this.aggregateByOperationCategory(transactions);
    const aggregate = this.aggregateTotals(transactions);

    return {
      workflowTransactionCount: normalizedInputs.length,
      uniqueTransactionCount: uniqueInputs.length,
      duplicateHashes,
      transactions,
      bySourceAccount,
      byStage,
      byOperationCategory,
      aggregate,
      missingInformation: allMissing,
      limitations: this.buildLimitations(),
    };
  }

  /* ---------------------------------------------------------------------- */
  /*                        Per-transaction analysis                        */
  /* ---------------------------------------------------------------------- */

  private async analyzeTransaction(
    input: WorkflowTransactionInput,
    ctx: {
      horizon?: Horizon.Server;
      sorobanRpc?: SorobanRpc.Server;
      transactionRecords?: Record<string, any>;
      sorobanResourceUsage?: Record<string, SorobanResourceUsage>;
      feeEstimates?: Record<string, number>;
    },
  ): Promise<TransactionCostBreakdown> {
    const missing: MissingInformation[] = [];
    const hash = input.hash;

    let record: any | undefined = ctx.transactionRecords?.[hash];

    if (!record && ctx.horizon) {
      try {
        record = await ctx.horizon.transactions().transaction(hash).call();
      } catch (err) {
        missing.push({
          hash,
          field: 'transactionRecord',
          reason: `Unable to retrieve transaction record: ${(err as Error).message}`,
        });
      }
    } else if (!record && !ctx.horizon) {
      missing.push({
        hash,
        field: 'transactionRecord',
        reason: 'No transaction record supplied and no Horizon client configured.',
      });
    }

    const sourceAccount: string | undefined =
      record?.source_account ?? record?.sourceAccount ?? undefined;

    const successful: boolean | undefined =
      typeof record?.successful === 'boolean' ? record.successful : undefined;

    const operations: any[] = Array.isArray(record?.operations)
      ? record.operations
      : [];

    const operationCategories: OperationCategory[] = operations.map((op) =>
      categorizeOperation(op),
    );

    // Recorded transaction fee (in stroops).
    let recordedTransactionFee: number | undefined;
    if (record) {
      const feeCharged = toStroops(record.fee_charged ?? record.feeCharged);
      const maxFee = toStroops(record.max_fee ?? record.maxFee);
      // Prefer fee_charged (actual recorded fee). Fall back to max_fee only
      // when fee_charged is unavailable, and mark it as estimated.
      if (feeCharged !== undefined) {
        recordedTransactionFee = feeCharged;
      } else if (maxFee !== undefined) {
        recordedTransactionFee = undefined;
        missing.push({
          hash,
          field: 'fee_charged',
          reason:
            'Recorded fee_charged not available; max_fee present but is not a recorded cost.',
        });
      } else {
        missing.push({
          hash,
          field: 'fee_charged',
          reason: 'Transaction record does not contain fee information.',
        });
      }
    }

    // Soroban resource usage.
    let sorobanUsage: SorobanResourceUsage | undefined =
      ctx.sorobanResourceUsage?.[hash];

    if (!sorobanUsage && record) {
      const resourceFee = toStroops(
        record?.fee_meta?.resource_fee ??
          record?.feeMeta?.resourceFee ??
          record?.resource_fee ??
          record?.resourceFee,
      );
      if (resourceFee !== undefined) {
        sorobanUsage = {
          resourceFee,
          classification: 'recorded',
          source: 'transaction-record',
        };
      }
    }

    if (!sorobanUsage && ctx.sorobanRpc && this.isSorobanTransaction(record)) {
      try {
        const rpcResult = await this.fetchSorobanResourceUsage(
          ctx.sorobanRpc,
          hash,
        );
        if (rpcResult) {
          sorobanUsage = rpcResult;
        }
      } catch (err) {
        missing.push({
          hash,
          field: 'sorobanResourceUsage',
          reason: `Unable to retrieve Soroban resource usage: ${(err as Error).message}`,
        });
      }
    }

    const isSoroban = this.isSorobanTransaction(record) || !!sorobanUsage;

    let recordedSorobanResourceFee: number | undefined;
    let sorobanClassification: CostClassification = 'unknown';

    if (sorobanUsage?.resourceFee !== undefined) {
      recordedSorobanResourceFee = sorobanUsage.resourceFee;
      sorobanClassification = sorobanUsage.classification ?? 'recorded';
    } else if (isSoroban) {
      missing.push({
        hash,
        field: 'sorobanResourceFee',
        reason:
          'Soroban transaction but reliable resource fee information is unavailable.',
      });
    }

    // Fee classification.
    let feeClassification: CostClassification = 'unknown';
    if (recordedTransactionFee !== undefined) {
      feeClassification = 'recorded';
    }

    // Estimated fee (kept strictly separate from recorded costs).
    const estimatedFee = toStroops(ctx.feeEstimates?.[hash]);
    if (estimatedFee !== undefined && feeClassification === 'unknown') {
      feeClassification = 'estimated';
    }

    const recordedTotal =
      recordedTransactionFee !== undefined ||
      recordedSorobanResourceFee !== undefined
        ? (recordedTransactionFee ?? 0) + (recordedSorobanResourceFee ?? 0)
        : undefined;

    const estimatedTotal =
      estimatedFee !== undefined
        ? estimatedFee + (recordedSorobanResourceFee ?? 0)
        : undefined;

    // Operation-level attribution is only available if the record explicitly
    // provides per-operation fee data. Stellar records fees at tx level.
    const operationLevelAttributionAvailable = operations.some(
      (op) => op?.fee !== undefined || op?.fee_charged !== undefined,
    );

    return {
      hash,
      stage: input.stage,
      label: input.label,
      sourceAccount,
      successful,
      operationCount: record ? operations.length : undefined,
      operationCategories,
      recordedTransactionFee,
      recordedSorobanResourceFee,
      estimatedFee,
      feeClassification,
      sorobanClassification,
      recordedTotal,
      estimatedTotal,
      operationLevelAttributionAvailable,
      missing,
    };
  }

  private isSorobanTransaction(record: any): boolean {
    if (!record) return false;
    if (record?.envelope_xdr || record?.envelopeXdr) {
      // Heuristic: Soroban transactions typically have fee_meta with resource
      // fee or an invoke_host_function operation.
      const ops: any[] = Array.isArray(record?.operations) ? record.operations : [];
      if (ops.some((op) => categorizeOperation(op) === 'invoke_host_function')) {
        return true;
      }
    }
    const ops: any[] = Array.isArray(record?.operations) ? record.operations : [];
    return ops.some(
      (op) =>
        categorizeOperation(op) === 'invoke_host_function' ||
        categorizeOperation(op) === 'extend_footprint_ttl' ||
        categorizeOperation(op) === 'restore_footprint',
    );
  }

  private async fetchSorobanResourceUsage(
    rpc: SorobanRpc.Server,
    hash: string,
  ): Promise<SorobanResourceUsage | undefined> {
    try {
      const tx = await rpc.getTransaction(hash);
      if (!tx) return undefined;

      const resultMeta = (tx as any)?.resultMetaXdr ?? (tx as any)?.resultMeta;
      const resourceFee = toStroops(
        (tx as any)?.feeBump?.feeCharged ??
          (tx as any)?.feeCharged ??
          (resultMeta as any)?.resourceFee,
      );

      if (resourceFee === undefined) return undefined;

      return {
        resourceFee,
        classification: 'recorded',
        source: 'soroban-rpc',
      };
    } catch {
      return undefined;
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                              Aggregation                               */
  /* ---------------------------------------------------------------------- */

  private aggregateBySourceAccount(
    transactions: TransactionCostBreakdown[],
  ): SourceAccountCostSummary[] {
    const map = new Map<string, SourceAccountCostSummary>();

    for (const tx of transactions) {
      const account = tx.sourceAccount ?? 'unknown';
      let summary = map.get(account);
      if (!summary) {
        summary = {
          sourceAccount: account,
          transactionCount: 0,
          recordedTransactionFees: 0,
          recordedSorobanResourceFees: 0,
          recordedTotal: 0,
          estimatedTotal: 0,
          hasMissingInformation: false,
        };
        map.set(account, summary);
      }

      summary.transactionCount += 1;
      summary.recordedTransactionFees += tx.recordedTransactionFee ?? 0;
      summary.recordedSorobanResourceFees += tx.recordedSorobanResourceFee ?? 0;
      summary.recordedTotal += tx.recordedTotal ?? 0;
      summary.estimatedTotal += tx.estimatedTotal ?? 0;
      if (tx.missing.length > 0) summary.hasMissingInformation = true;
    }

    return Array.from(map.values());
  }

  private aggregateByStage(
    transactions: TransactionCostBreakdown[],
  ): StageCostSummary[] {
    const map = new Map<string, StageCostSummary>();

    for (const tx of transactions) {
      const stage = tx.stage ?? 'unassigned';
      let summary = map.get(stage);
      if (!summary) {
        summary = {
          stage,
          transactionCount: 0,
          recordedTransactionFees: 0,
          recordedSorobanResourceFees: 0,
          recordedTotal: 0,
          estimatedTotal: 0,
          hasMissingInformation: false,
        };
        map.set(stage, summary);
      }

      summary.transactionCount += 1;
      summary.recordedTransactionFees += tx.recordedTransactionFee ?? 0;
      summary.recordedSorobanResourceFees += tx.recordedSorobanResourceFee ?? 0;
      summary.recordedTotal += tx.recordedTotal ?? 0;
      summary.estimatedTotal += tx.estimatedTotal ?? 0;
      if (tx.missing.length > 0) summary.hasMissingInformation = true;
    }

    return Array.from(map.values());
  }

  private aggregateByOperationCategory(
    transactions: TransactionCostBreakdown[],
  ): OperationCategoryCostSummary[] {
    const map = new Map<OperationCategory, OperationCategoryCostSummary>();

    for (const tx of transactions) {
      const categories = new Set(tx.operationCategories);
      for (const category of categories) {
        let summary = map.get(category);
        if (!summary) {
          summary = {
            category,
            operationCount: 0,
            transactionCount: 0,
            recordedTransactionFeesOfContainingTransactions: 0,
            operationLevelAttributionAvailable: false,
          };
          map.set(category, summary);
        }

        summary.transactionCount += 1;
        summary.operationCount += tx.operationCategories.filter(
          (c) => c === category,
        ).length;
        summary.recordedTransactionFeesOfContainingTransactions +=
          tx.recordedTransactionFee ?? 0;
        if (tx.operationLevelAttributionAvailable) {
          summary.operationLevelAttributionAvailable = true;
        }
      }
    }

    return Array.from(map.values());
  }

  private aggregateTotals(transactions: TransactionCostBreakdown[]) {
    let recordedTransactionFees = 0;
    let recordedSorobanResourceFees = 0;
    let recordedTotal = 0;
    let estimatedTotal = 0;
    let transactionsWithRecordedFees = 0;
    let transactionsWithMissingFees = 0;
    let transactionsWithSorobanResourceFees = 0;
    let transactionsWithMissingSorobanResourceFees = 0;

    for (const tx of transactions) {
      if (tx.recordedTransactionFee !== undefined) {
        recordedTransactionFees += tx.recordedTransactionFee;
        transactionsWithRecordedFees += 1;
      } else {
        transactionsWithMissingFees += 1;
      }

      if (tx.recordedSorobanResourceFee !== undefined) {
        recordedSorobanResourceFees += tx.recordedSorobanResourceFee;
        transactionsWithSorobanResourceFees += 1;
      } else if (tx.sorobanClassification === 'unknown' && tx.missing.some((m) => m.field === 'sorobanResourceFee')) {
        transactionsWithMissingSorobanResourceFees += 1;
      }

      recordedTotal += tx.recordedTotal ?? 0;
      estimatedTotal += tx.estimatedTotal ?? 0;
    }

    return {
      recordedTransactionFees,
      recordedSorobanResourceFees,
      recordedTotal,
      estimatedTotal,
      transactionsWithRecordedFees,
      transactionsWithMissingFees,
      transactionsWithSorobanResourceFees,
      transactionsWithMissingSorobanResourceFees,
    };
  }

  private buildLimitations(): string[] {
    return [
      'Stellar records transaction fees at the transaction level; operation-level fee attribution is not claimed unless explicitly provided by the data source.',
      'Soroban resource fees are included only when reliable resource fee information is available from the transaction record or Soroban RPC.',
      'Estimated fees are reported separately and are never merged into recorded network cost totals.',
      'Missing fee or resource information is reported explicitly and is not treated as zero.',
      'Duplicate transaction hashes are deduplicated to prevent double-counting.',
    ];
  }
}

/* -------------------------------------------------------------------------- */
/*                            Formatting helpers                              */
/* -------------------------------------------------------------------------- */

export function formatStroopsToXlm(stroops: number): string {
  return (stroops / STROOPS_PER_XLM).toFixed(7);
}

export function formatWorkflowCostReportHuman(
  report: WorkflowCostAttributionReport,
): string {
  const lines: string[] = [];
  lines.push('Workflow Cost Attribution Report');
  lines.push('================================');
  lines.push(
    `Transactions: ${report.uniqueTransactionCount} unique (${report.workflowTransactionCount} supplied)`,
  );
  if (report.duplicateHashes.length > 0) {
    lines.push(`Duplicates removed: ${report.duplicateHashes.join(', ')}`);
  }
  lines.push('');
  lines.push('Aggregate Costs:');
  lines.push(
    `  Recorded transaction fees: ${report.aggregate.recordedTransactionFees} stroops (${formatStroopsToXlm(report.aggregate.recordedTransactionFees)} XLM)`,
  );
  lines.push(
    `  Recorded Soroban resource fees: ${report.aggregate.recordedSorobanResourceFees} stroops (${formatStroopsToXlm(report.aggregate.recordedSorobanResourceFees)} XLM)`,
  );
  lines.push(
    `  Recorded total: ${report.aggregate.recordedTotal} stroops (${formatStroopsToXlm(report.aggregate.recordedTotal)} XLM)`,
  );
  lines.push(
    `  Estimated total: ${report.aggregate.estimatedTotal} stroops (${formatStroopsToXlm(report.aggregate.estimatedTotal)} XLM)`,
  );
  lines.push(
    `  Transactions with recorded fees: ${report.aggregate.transactionsWithRecordedFees}`,
  );
  lines.push(
    `  Transactions with missing fees: ${report.aggregate.transactionsWithMissingFees}`,
  );
  lines.push('');

  lines.push('By Transaction:');
  for (const tx of report.transactions) {
    lines.push(`  - ${tx.hash}${tx.stage ? ` [stage: ${tx.stage}]` : ''}`);
    if (tx.sourceAccount) lines.push(`      source: ${tx.sourceAccount}`);
    if (tx.recordedTransactionFee !== undefined) {
      lines.push(`      recorded fee: ${tx.recordedTransactionFee} stroops`);
    } else {
      lines.push('      recorded fee: UNKNOWN');
    }
    if (tx.recordedSorobanResourceFee !== undefined) {
      lines.push(
        `      soroban resource fee: ${tx.recordedSorobanResourceFee} stroops`,
      );
    }
    if (tx.estimatedFee !== undefined) {
      lines.push(`      estimated fee: ${tx.estimatedFee} stroops`);
    }
    if (tx.operationCategories.length > 0) {
      lines.push(`      operations: ${tx.operationCategories.join(', ')}`);
    }
    if (tx.missing.length > 0) {
      for (const m of tx.missing) {
        lines.push(`      missing ${m.field}: ${m.reason}`);
      }
    }
  }
  lines.push('');

  if (report.bySourceAccount.length > 0) {
    lines.push('By Source Account:');
    for (const acct of report.bySourceAccount) {
      lines.push(
        `  - ${acct.sourceAccount}: ${acct.transactionCount} tx, recorded total ${acct.recordedTotal} stroops`,
      );
    }
    lines.push('');
  }

  if (report.byStage.length > 0) {
    lines.push('By Stage:');
    for (const stage of report.byStage) {
      lines.push(
        `  - ${stage.stage}: ${stage.transactionCount} tx, recorded total ${stage.recordedTotal} stroops`,
      );
    }
    lines.push('');
  }

  lines.push('Limitations:');
  for (const limitation of report.limitations) {
    lines.push(`  - ${limitation}`);
  }

  return lines.join('\n');
}

export function formatWorkflowCostReportJson(
  report: WorkflowCostAttributionReport,
): string {
  return JSON.stringify(report, null, 2);
}

export default WorkflowCostAttributionService;