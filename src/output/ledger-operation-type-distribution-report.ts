import chalk from 'chalk';
import { formatTable } from '../utils/formatters';

/**
 * A single operation type distribution entry.
 */
export interface OperationTypeDistributionEntry {
  /** Operation type name as decoded from Stellar XDR (e.g. "payment", "createAccount"). */
  operationType: string;
  /** Total number of operations of this type observed. */
  operationCount: number;
  /** Number of distinct transactions containing at least one operation of this type. */
  transactionCount: number;
  /** Percentage share of total operations (0-100). */
  percentage: number;
  /** Optional transaction hashes referencing selected operations of this type. */
  transactionHashes?: string[];
}

/**
 * Distribution statistics for a single ledger.
 */
export interface LedgerOperationTypeDistribution {
  /** Ledger sequence number. */
  ledgerSequence: number;
  /** Total number of operations observed in this ledger. */
  totalOperations: number;
  /** Total number of transactions observed in this ledger. */
  totalTransactions: number;
  /** Per-operation-type distribution entries. */
  entries: OperationTypeDistributionEntry[];
  /** Number of transactions containing more than one distinct operation type. */
  mixedOperationTransactionCount: number;
  /** Optional transaction hashes of transactions containing multiple operation types. */
  mixedOperationTransactionHashes?: string[];
}

/**
 * Diagnostic describing an unsupported or undecodable operation representation.
 */
export interface UnsupportedOperationDiagnostic {
  /** Ledger sequence where the issue was observed. */
  ledgerSequence: number;
  /** Optional transaction hash where the issue was observed. */
  transactionHash?: string;
  /** Optional operation index within the transaction. */
  operationIndex?: number;
  /** Raw or partially decoded representation. */
  representation: string;
  /** Human-readable reason the operation could not be classified. */
  reason: string;
}

/**
 * Aggregate distribution across all analyzed ledgers.
 */
export interface AggregateOperationTypeDistribution {
  /** Total number of operations across all ledgers. */
  totalOperations: number;
  /** Total number of transactions across all ledgers. */
  totalTransactions: number;
  /** Per-operation-type aggregate entries. */
  entries: OperationTypeDistributionEntry[];
  /** Number of ledgers analyzed. */
  ledgerCount: number;
}

/**
 * Full result of a ledger operation type distribution analysis.
 */
export interface LedgerOperationTypeDistributionResult {
  /** Per-ledger distributions, sorted by ledger sequence. */
  ledgers: LedgerOperationTypeDistribution[];
  /** Aggregate distribution across all ledgers. */
  aggregate: AggregateOperationTypeDistribution;
  /** Diagnostics for unsupported or undecodable operations. */
  unsupportedOperations: UnsupportedOperationDiagnostic[];
  /** Optional filter applied by operation type. */
  operationTypeFilter?: string[];
  /** Optional filter applied by ledger sequence. */
  ledgerSequenceFilter?: number[];
}

const NOTE_LINES = [
  'Note: Operation counts and distinct transaction counts are separate metrics.',
  '      A single transaction may contain multiple operations, and repeated operation',
  '      types within one transaction count once toward the transaction count.',
  'Note: Unsupported or undecodable operations are reported as diagnostics and are',
  '      never fabricated into a classified operation type.',
];

function formatPercentage(value: number): string {
  if (!Number.isFinite(value)) {
    return '0.00%';
  }
  return `${value.toFixed(2)}%`;
}

function sortEntries(
  entries: OperationTypeDistributionEntry[],
): OperationTypeDistributionEntry[] {
  return [...entries].sort((a, b) => {
    if (b.operationCount !== a.operationCount) {
      return b.operationCount - a.operationCount;
    }
    if (b.transactionCount !== a.transactionCount) {
      return b.transactionCount - a.transactionCount;
    }
    return a.operationType.localeCompare(b.operationType);
  });
}

function buildDistributionTable(
  entries: OperationTypeDistributionEntry[],
  includeHashes: boolean,
): string {
  const sorted = sortEntries(entries);
  const headers = ['Operation Type', 'Operations', 'Transactions', 'Share'];
  if (includeHashes) {
    headers.push('Transaction Hashes');
  }

  const rows = sorted.map((entry) => {
    const row = [
      entry.operationType,
      String(entry.operationCount),
      String(entry.transactionCount),
      formatPercentage(entry.percentage),
    ];
    if (includeHashes) {
      const hashes = entry.transactionHashes ?? [];
      row.push(hashes.length > 0 ? hashes.join(', ') : '-');
    }
    return row;
  });

  if (rows.length === 0) {
    return chalk.gray('  (no operations)');
  }

  return formatTable(headers, rows);
}

/**
 * Formats the ledger operation type distribution result as a deterministic
 * human-readable report.
 */
export function formatLedgerOperationTypeDistributionReport(
  result: LedgerOperationTypeDistributionResult,
): string {
  const lines: string[] = [];

  lines.push(
    chalk.bold('Stellar Core Ledger Operation Type Distribution Report'),
  );
  lines.push('');

  if (result.operationTypeFilter && result.operationTypeFilter.length > 0) {
    lines.push(
      `Operation Type Filter: ${[...result.operationTypeFilter].sort().join(', ')}`,
    );
  }
  if (result.ledgerSequenceFilter && result.ledgerSequenceFilter.length > 0) {
    lines.push(
      `Ledger Sequence Filter: ${[...result.ledgerSequenceFilter]
        .sort((a, b) => a - b)
        .join(', ')}`,
    );
  }
  if (
    (result.operationTypeFilter && result.operationTypeFilter.length > 0) ||
    (result.ledgerSequenceFilter && result.ledgerSequenceFilter.length > 0)
  ) {
    lines.push('');
  }

  const ledgers = [...result.ledgers].sort(
    (a, b) => a.ledgerSequence - b.ledgerSequence,
  );

  for (const ledger of ledgers) {
    lines.push(
      chalk.bold(`Ledger ${ledger.ledgerSequence}`),
    );
    lines.push(
      `  Total Operations: ${ledger.totalOperations} | Total Transactions: ${ledger.totalTransactions}`,
    );

    const includeHashes = ledger.entries.some(
      (entry) => (entry.transactionHashes?.length ?? 0) > 0,
    );
    lines.push(buildDistributionTable(ledger.entries, includeHashes));

    if (ledger.mixedOperationTransactionCount > 0) {
      lines.push(
        chalk.yellow(
          `  Mixed-operation transactions: ${ledger.mixedOperationTransactionCount}`,
        ),
      );
      if (
        ledger.mixedOperationTransactionHashes &&
        ledger.mixedOperationTransactionHashes.length > 0
      ) {
        const hashes = [...ledger.mixedOperationTransactionHashes].sort();
        lines.push(`  Mixed-operation transaction hashes: ${hashes.join(', ')}`);
      }
    }
    lines.push('');
  }

  lines.push(chalk.bold('Aggregate Distribution'));
  lines.push(
    `  Ledgers Analyzed: ${result.aggregate.ledgerCount} | Total Operations: ${result.aggregate.totalOperations} | Total Transactions: ${result.aggregate.totalTransactions}`,
  );
  const includeAggregateHashes = result.aggregate.entries.some(
    (entry) => (entry.transactionHashes?.length ?? 0) > 0,
  );
  lines.push(
    buildDistributionTable(result.aggregate.entries, includeAggregateHashes),
  );
  lines.push('');

  if (result.unsupportedOperations.length > 0) {
    lines.push(chalk.bold(chalk.red('Unsupported / Undecodable Operations')));
    const sortedDiagnostics = [...result.unsupportedOperations].sort((a, b) => {
      if (a.ledgerSequence !== b.ledgerSequence) {
        return a.ledgerSequence - b.ledgerSequence;
      }
      const hashA = a.transactionHash ?? '';
      const hashB = b.transactionHash ?? '';
      if (hashA !== hashB) {
        return hashA.localeCompare(hashB);
      }
      return (a.operationIndex ?? -1) - (b.operationIndex ?? -1);
    });

    for (const diagnostic of sortedDiagnostics) {
      const parts = [`Ledger ${diagnostic.ledgerSequence}`];
      if (diagnostic.transactionHash) {
        parts.push(`tx ${diagnostic.transactionHash}`);
      }
      if (diagnostic.operationIndex !== undefined) {
        parts.push(`op #${diagnostic.operationIndex}`);
      }
      lines.push(
        chalk.red(`  - ${parts.join(' | ')}: ${diagnostic.reason}`),
      );
      lines.push(`    Representation: ${diagnostic.representation}`);
    }
    lines.push('');
  } else {
    lines.push(chalk.gray('No unsupported or undecodable operations detected.'));
    lines.push('');
  }

  for (const note of NOTE_LINES) {
    lines.push(chalk.gray(note));
  }

  return lines.join('\n');
}

function canonicalizeEntry(
  entry: OperationTypeDistributionEntry,
): Record<string, unknown> {
  const canonical: Record<string, unknown> = {
    operationType: entry.operationType,
    operationCount: entry.operationCount,
    transactionCount: entry.transactionCount,
    percentage: Number(entry.percentage.toFixed(4)),
  };
  if (entry.transactionHashes && entry.transactionHashes.length > 0) {
    canonical.transactionHashes = [...entry.transactionHashes].sort();
  }
  return canonical;
}

function canonicalizeEntries(
  entries: OperationTypeDistributionEntry[],
): Record<string, unknown>[] {
  return sortEntries(entries).map(canonicalizeEntry);
}

function canonicalizeLedger(
  ledger: LedgerOperationTypeDistribution,
): Record<string, unknown> {
  const canonical: Record<string, unknown> = {
    ledgerSequence: ledger.ledgerSequence,
    totalOperations: ledger.totalOperations,
    totalTransactions: ledger.totalTransactions,
    mixedOperationTransactionCount: ledger.mixedOperationTransactionCount,
    entries: canonicalizeEntries(ledger.entries),
  };
  if (
    ledger.mixedOperationTransactionHashes &&
    ledger.mixedOperationTransactionHashes.length > 0
  ) {
    canonical.mixedOperationTransactionHashes = [
      ...ledger.mixedOperationTransactionHashes,
    ].sort();
  }
  return canonical;
}

function canonicalizeDiagnostic(
  diagnostic: UnsupportedOperationDiagnostic,
): Record<string, unknown> {
  const canonical: Record<string, unknown> = {
    ledgerSequence: diagnostic.ledgerSequence,
    representation: diagnostic.representation,
    reason: diagnostic.reason,
  };
  if (diagnostic.transactionHash !== undefined) {
    canonical.transactionHash = diagnostic.transactionHash;
  }
  if (diagnostic.operationIndex !== undefined) {
    canonical.operationIndex = diagnostic.operationIndex;
  }
  return canonical;
}

/**
 * Formats the ledger operation type distribution result as deterministic JSON
 * with stable key ordering and sorted arrays.
 */
export function formatLedgerOperationTypeDistributionJson(
  result: LedgerOperationTypeDistributionResult,
): string {
  const ledgers = [...result.ledgers]
    .sort((a, b) => a.ledgerSequence - b.ledgerSequence)
    .map(canonicalizeLedger);

  const diagnostics = [...result.unsupportedOperations]
    .sort((a, b) => {
      if (a.ledgerSequence !== b.ledgerSequence) {
        return a.ledgerSequence - b.ledgerSequence;
      }
      const hashA = a.transactionHash ?? '';
      const hashB = b.transactionHash ?? '';
      if (hashA !== hashB) {
        return hashA.localeCompare(hashB);
      }
      return (a.operationIndex ?? -1) - (b.operationIndex ?? -1);
    })
    .map(canonicalizeDiagnostic);

  const payload: Record<string, unknown> = {
    ledgers,
    aggregate: {
      ledgerCount: result.aggregate.ledgerCount,
      totalOperations: result.aggregate.totalOperations,
      totalTransactions: result.aggregate.totalTransactions,
      entries: canonicalizeEntries(result.aggregate.entries),
    },
    unsupportedOperations: diagnostics,
    notes: [
      'Operation counts and distinct transaction counts are separate metrics.',
      'Unsupported or undecodable operations are reported as diagnostics and are never fabricated into a classified operation type.',
    ],
  };

  if (result.operationTypeFilter && result.operationTypeFilter.length > 0) {
    payload.operationTypeFilter = [...result.operationTypeFilter].sort();
  }
  if (result.ledgerSequenceFilter && result.ledgerSequenceFilter.length > 0) {
    payload.ledgerSequenceFilter = [...result.ledgerSequenceFilter].sort(
      (a, b) => a - b,
    );
  }

  return JSON.stringify(payload, null, 2);
}