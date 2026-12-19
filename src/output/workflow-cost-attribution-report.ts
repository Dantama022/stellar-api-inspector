import {
  WorkflowCostAttribution,
  WorkflowCostBreakdown,
  WorkflowCostEntry,
  WorkflowCostSourceAccount,
  WorkflowCostStage,
  WorkflowCostWarning,
  WorkflowCostClassification,
} from '../types/workflow-cost-attribution';

/**
 * Options controlling how a workflow cost attribution report is rendered.
 */
export interface WorkflowCostAttributionReportOptions {
  /** Render the report as JSON instead of human-readable text. */
  json?: boolean;
  /** Include per-transaction breakdowns (default: true). */
  includeTransactions?: boolean;
  /** Include per-source-account breakdowns (default: true). */
  includeSourceAccounts?: boolean;
  /** Include workflow stage groupings when stage labels are present (default: true). */
  includeStages?: boolean;
  /** Include missing-data warnings (default: true). */
  includeWarnings?: boolean;
  /** Include the documented attribution limitations and data sources (default: true). */
  includeLimitations?: boolean;
  /** Optional title override for the human-readable report. */
  title?: string;
}

const DEFAULT_OPTIONS: Required<
  Pick<
    WorkflowCostAttributionReportOptions,
    | 'json'
    | 'includeTransactions'
    | 'includeSourceAccounts'
    | 'includeStages'
    | 'includeWarnings'
    | 'includeLimitations'
  >
> = {
  json: false,
  includeTransactions: true,
  includeSourceAccounts: true,
  includeStages: true,
  includeWarnings: true,
  includeLimitations: true,
};

const DEFAULT_TITLE = 'Workflow Cost Attribution Report';

/**
 * Documented limitations of fee attribution. These are surfaced in the report so
 * consumers understand what the numbers do and do not represent.
 */
export const FEE_ATTRIBUTION_LIMITATIONS: readonly string[] = [
  'Stellar records fees at the transaction level; operation-level fee attribution is not claimed unless the underlying data explicitly provides it.',
  'Soroban resource fees are included only when reliable resource usage data is available for the transaction; otherwise they are reported as missing rather than zero.',
  'Estimated costs are derived from fee estimates and are clearly distinguished from recorded network costs.',
  'Unknown or missing fee information is reported as missing and is never silently treated as zero.',
  'Duplicate transaction records are de-duplicated by transaction hash so totals are not inflated.',
];

/**
 * Documented data sources used to build the attribution.
 */
export const FEE_ATTRIBUTION_DATA_SOURCES: readonly string[] = [
  'Transaction records retrieved via the Horizon transactions endpoint (recorded fees, source accounts, operation counts).',
  'Soroban transaction meta / resource usage data where available (resource fees, resource consumption).',
  'Fee estimation utilities for estimated (non-recorded) cost classification.',
];

function formatAmount(value: number | undefined | null): string {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return 'unknown';
  }
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 7,
  });
}

function formatClassification(classification: WorkflowCostClassification | undefined): string {
  switch (classification) {
    case 'recorded':
      return 'recorded';
    case 'estimated':
      return 'estimated';
    case 'mixed':
      return 'mixed (recorded + estimated)';
    case 'unknown':
    case undefined:
      return 'unknown';
    default:
      return String(classification);
  }
}

function padRight(value: string, width: number): string {
  if (value.length >= width) {
    return value;
  }
  return value + ' '.repeat(width - value.length);
}

function renderTable(headers: string[], rows: string[][]): string[] {
  const widths = headers.map((header, index) => {
    const columnValues = rows.map((row) => (row[index] ?? '').length);
    return Math.max(header.length, ...columnValues, 1);
  });

  const lines: string[] = [];
  lines.push(headers.map((header, index) => padRight(header, widths[index])).join('  ').trimEnd());
  lines.push(widths.map((width) => '-'.repeat(width)).join('  ').trimEnd());
  for (const row of rows) {
    lines.push(
      row
        .map((cell, index) => padRight(cell ?? '', widths[index]))
        .join('  ')
        .trimEnd(),
    );
  }
  return lines;
}

function renderAggregateTotals(attribution: WorkflowCostAttribution): string[] {
  const lines: string[] = [];
  lines.push('Aggregate Totals');
  lines.push('----------------');
  lines.push(`Transactions analyzed: ${attribution.transactionCount ?? 0}`);
  lines.push(`Duplicate transactions removed: ${attribution.duplicateCount ?? 0}`);
  lines.push(`Recorded transaction fees: ${formatAmount(attribution.recordedTransactionFees)}`);
  lines.push(`Recorded Soroban resource fees: ${formatAmount(attribution.recordedSorobanResourceFees)}`);
  lines.push(`Recorded total fees: ${formatAmount(attribution.recordedTotalFees)}`);
  lines.push(`Estimated total fees: ${formatAmount(attribution.estimatedTotalFees)}`);
  lines.push(`Aggregate total fees: ${formatAmount(attribution.totalFees)}`);
  lines.push(`Cost classification: ${formatClassification(attribution.classification)}`);
  if (attribution.missingFeeTransactionCount !== undefined) {
    lines.push(`Transactions with missing fee information: ${attribution.missingFeeTransactionCount}`);
  }
  return lines;
}

function renderTransactionBreakdown(entries: WorkflowCostEntry[]): string[] {
  const lines: string[] = [];
  lines.push('Per-Transaction Breakdown');
  lines.push('-------------------------');
  const rows = entries.map((entry) => [
    entry.transactionHash ?? 'unknown',
    entry.sourceAccount ?? 'unknown',
    entry.stage ?? '-',
    entry.status ?? 'unknown',
    formatAmount(entry.transactionFee),
    formatAmount(entry.sorobanResourceFee),
    formatAmount(entry.totalFee),
    formatClassification(entry.classification),
    entry.missingFeeInformation ? 'missing' : 'complete',
  ]);
  lines.push(
    ...renderTable(
      [
        'Transaction',
        'Source Account',
        'Stage',
        'Status',
        'Tx Fee',
        'Soroban Fee',
        'Total',
        'Class',
        'Data',
      ],
      rows,
    ),
  );
  return lines;
}

function renderSourceAccountBreakdown(accounts: WorkflowCostSourceAccount[]): string[] {
  const lines: string[] = [];
  lines.push('Per-Source-Account Breakdown');
  lines.push('----------------------------');
  const rows = accounts.map((account) => [
    account.sourceAccount ?? 'unknown',
    String(account.transactionCount ?? 0),
    formatAmount(account.recordedFees),
    formatAmount(account.estimatedFees),
    formatAmount(account.totalFees),
    formatClassification(account.classification),
  ]);
  lines.push(
    ...renderTable(
      ['Source Account', 'Tx Count', 'Recorded', 'Estimated', 'Total', 'Class'],
      rows,
    ),
  );
  return lines;
}

function renderStageBreakdown(stages: WorkflowCostStage[]): string[] {
  const lines: string[] = [];
  lines.push('Workflow Stage Breakdown');
  lines.push('------------------------');
  const rows = stages.map((stage) => [
    stage.stage ?? '(unlabeled)',
    String(stage.transactionCount ?? 0),
    formatAmount(stage.recordedFees),
    formatAmount(stage.estimatedFees),
    formatAmount(stage.totalFees),
    formatClassification(stage.classification),
  ]);
  lines.push(
    ...renderTable(
      ['Stage', 'Tx Count', 'Recorded', 'Estimated', 'Total', 'Class'],
      rows,
    ),
  );
  return lines;
}

function renderWarnings(warnings: WorkflowCostWarning[]): string[] {
  const lines: string[] = [];
  lines.push('Warnings');
  lines.push('--------');
  for (const warning of warnings) {
    const prefix = warning.transactionHash ? `[${warning.transactionHash}] ` : '';
    lines.push(`- ${prefix}${warning.message}`);
  }
  return lines;
}

function renderLimitations(): string[] {
  const lines: string[] = [];
  lines.push('Fee Attribution Limitations');
  lines.push('---------------------------');
  for (const limitation of FEE_ATTRIBUTION_LIMITATIONS) {
    lines.push(`- ${limitation}`);
  }
  lines.push('');
  lines.push('Data Sources');
  lines.push('------------');
  for (const source of FEE_ATTRIBUTION_DATA_SOURCES) {
    lines.push(`- ${source}`);
  }
  return lines;
}

function buildJsonReport(
  attribution: WorkflowCostAttribution,
  options: Required<
    Pick<
      WorkflowCostAttributionReportOptions,
      | 'includeTransactions'
      | 'includeSourceAccounts'
      | 'includeStages'
      | 'includeWarnings'
      | 'includeLimitations'
    >
  >,
): Record<string, unknown> {
  const report: Record<string, unknown> = {
    aggregate: {
      transactionCount: attribution.transactionCount ?? 0,
      duplicateCount: attribution.duplicateCount ?? 0,
      recordedTransactionFees: attribution.recordedTransactionFees ?? null,
      recordedSorobanResourceFees: attribution.recordedSorobanResourceFees ?? null,
      recordedTotalFees: attribution.recordedTotalFees ?? null,
      estimatedTotalFees: attribution.estimatedTotalFees ?? null,
      totalFees: attribution.totalFees ?? null,
      classification: attribution.classification ?? 'unknown',
      missingFeeTransactionCount: attribution.missingFeeTransactionCount ?? null,
    },
  };

  if (options.includeTransactions) {
    report.transactions = (attribution.transactions ?? []).map((entry) => ({
      transactionHash: entry.transactionHash ?? null,
      sourceAccount: entry.sourceAccount ?? null,
      stage: entry.stage ?? null,
      status: entry.status ?? null,
      transactionFee: entry.transactionFee ?? null,
      sorobanResourceFee: entry.sorobanResourceFee ?? null,
      totalFee: entry.totalFee ?? null,
      classification: entry.classification ?? 'unknown',
      missingFeeInformation: entry.missingFeeInformation ?? false,
    }));
  }

  if (options.includeSourceAccounts) {
    report.sourceAccounts = (attribution.sourceAccounts ?? []).map((account) => ({
      sourceAccount: account.sourceAccount ?? null,
      transactionCount: account.transactionCount ?? 0,
      recordedFees: account.recordedFees ?? null,
      estimatedFees: account.estimatedFees ?? null,
      totalFees: account.totalFees ?? null,
      classification: account.classification ?? 'unknown',
    }));
  }

  if (options.includeStages) {
    report.stages = (attribution.stages ?? []).map((stage) => ({
      stage: stage.stage ?? null,
      transactionCount: stage.transactionCount ?? 0,
      recordedFees: stage.recordedFees ?? null,
      estimatedFees: stage.estimatedFees ?? null,
      totalFees: stage.totalFees ?? null,
      classification: stage.classification ?? 'unknown',
    }));
  }

  if (options.includeWarnings) {
    report.warnings = (attribution.warnings ?? []).map((warning) => ({
      transactionHash: warning.transactionHash ?? null,
      code: warning.code ?? null,
      message: warning.message,
    }));
  }

  if (options.includeLimitations) {
    report.limitations = [...FEE_ATTRIBUTION_LIMITATIONS];
    report.dataSources = [...FEE_ATTRIBUTION_DATA_SOURCES];
  }

  return report;
}

/**
 * Render a workflow cost attribution report as either human-readable text or JSON.
 */
export function formatWorkflowCostAttributionReport(
  attribution: WorkflowCostAttribution,
  options: WorkflowCostAttributionReportOptions = {},
): string {
  const resolved = { ...DEFAULT_OPTIONS, ...options };

  if (resolved.json) {
    return JSON.stringify(buildJsonReport(attribution, resolved), null, 2);
  }

  const sections: string[][] = [];
  const title = options.title ?? DEFAULT_TITLE;

  sections.push([title, '='.repeat(title.length)]);

  sections.push(renderAggregateTotals(attribution));

  if (resolved.includeTransactions && (attribution.transactions?.length ?? 0) > 0) {
    sections.push(renderTransactionBreakdown(attribution.transactions ?? []));
  }

  if (resolved.includeSourceAccounts && (attribution.sourceAccounts?.length ?? 0) > 0) {
    sections.push(renderSourceAccountBreakdown(attribution.sourceAccounts ?? []));
  }

  if (resolved.includeStages && (attribution.stages?.length ?? 0) > 0) {
    sections.push(renderStageBreakdown(attribution.stages ?? []));
  }

  if (resolved.includeWarnings && (attribution.warnings?.length ?? 0) > 0) {
    sections.push(renderWarnings(attribution.warnings ?? []));
  }

  if (resolved.includeLimitations) {
    sections.push(renderLimitations());
  }

  return sections.map((section) => section.join('\n')).join('\n\n');
}

/**
 * Convenience helper to render a workflow cost attribution report as JSON.
 */
export function formatWorkflowCostAttributionReportJson(
  attribution: WorkflowCostAttribution,
  options: Omit<WorkflowCostAttributionReportOptions, 'json'> = {},
): string {
  return formatWorkflowCostAttributionReport(attribution, { ...options, json: true });
}

/**
 * Convenience helper to render a workflow cost attribution report as human-readable text.
 */
export function formatWorkflowCostAttributionReportText(
  attribution: WorkflowCostAttribution,
  options: Omit<WorkflowCostAttributionReportOptions, 'json'> = {},
): string {
  return formatWorkflowCostAttributionReport(attribution, { ...options, json: false });
}

export type { WorkflowCostBreakdown };