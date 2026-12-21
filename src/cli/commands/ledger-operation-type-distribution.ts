import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import {
  analyzeOperationTypeDistribution,
  OperationTypeDistributionOptions,
  OperationTypeDistributionReport,
  OperationTypeFilter,
} from '../../services/ledger-operation-type-distribution';
import {
  formatOperationTypeDistributionReport,
  formatOperationTypeDistributionReportJson,
} from '../../utils/ledger-operation-type-distribution-output';
import { exitCodeForError } from '../exit-codes';

export interface LedgerOperationTypeDistributionCliOptions {
  groupByLedger?: boolean;
  compare?: boolean;
  filterType?: string[];
  filterLedger?: string[];
  includeTxHashes?: boolean;
  json?: boolean;
  output?: string;
  ledger?: string;
}

interface ResolvedInput {
  label: string;
  xdr: string;
  ledgerSequence?: number;
}

function isLikelyBase64(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    return false;
  }
  const compact = trimmed.replace(/\s+/g, '');
  return compact.length % 4 === 0 && compact.length >= 8;
}

function parseLedgerSequence(value: string | undefined, label: string): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `Invalid ledger sequence "${value}" for input "${label}". Expected a non-negative integer.`
    );
  }
  return parsed;
}

function readInput(input: string, ledgerOption: string | undefined): ResolvedInput {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new Error('Empty transaction envelope XDR input provided.');
  }

  const candidatePath = path.resolve(trimmed);
  let exists = false;
  try {
    exists = fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile();
  } catch {
    exists = false;
  }

  if (exists) {
    let content: string;
    try {
      content = fs.readFileSync(candidatePath, 'utf8');
    } catch (error) {
      throw new Error(
        `Failed to read transaction envelope XDR file "${trimmed}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    const xdr = content.trim();
    if (xdr.length === 0) {
      throw new Error(`Transaction envelope XDR file "${trimmed}" is empty.`);
    }
    return {
      label: trimmed,
      xdr,
      ledgerSequence: parseLedgerSequence(ledgerOption, trimmed),
    };
  }

  if (isLikelyBase64(trimmed)) {
    return {
      label: 'inline-xdr',
      xdr: trimmed.replace(/\s+/g, ''),
      ledgerSequence: parseLedgerSequence(ledgerOption, 'inline-xdr'),
    };
  }

  throw new Error(
    `Input "${trimmed}" is neither an existing file path nor a valid base64-encoded transaction envelope XDR.`
  );
}

function parseFilterTypes(values: string[] | undefined): OperationTypeFilter[] | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }
  const filters: OperationTypeFilter[] = [];
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        filters.push(trimmed as OperationTypeFilter);
      }
    }
  }
  return filters.length > 0 ? filters : undefined;
}

function parseFilterLedgers(values: string[] | undefined): number[] | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }
  const ledgers: number[] = [];
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(
          `Invalid --filter-ledger value "${trimmed}". Expected a non-negative integer.`
        );
      }
      ledgers.push(parsed);
    }
  }
  return ledgers.length > 0 ? ledgers : undefined;
}

function writeOutput(content: string, outputPath: string | undefined): void {
  if (outputPath) {
    const resolved = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
  } else {
    process.stdout.write(content.endsWith('\n') ? content : `${content}\n`);
  }
}

export function registerLedgerOperationTypeDistributionCommand(program: Command): void {
  program
    .command('ledger-op-type-distribution')
    .description(
      'Analyze the distribution of Stellar operation types across one or more ledger transaction artifacts'
    )
    .argument(
      '<inputs...>',
      'Transaction envelope XDR inputs (file paths or inline base64 strings)'
    )
    .option(
      '--ledger <sequence>',
      'Associate a ledger sequence with the supplied input (single input only)'
    )
    .option('--group-by-ledger', 'Group operation type statistics by ledger sequence')
    .option('--compare', 'Compare operation type distributions across supplied ledgers')
    .option(
      '--filter-type <types>',
      'Filter results to the given operation type(s); may be repeated or comma-separated',
      (value: string, previous: string[] | undefined) => {
        const next = previous ? [...previous] : [];
        next.push(value);
        return next;
      }
    )
    .option(
      '--filter-ledger <sequences>',
      'Filter results to the given ledger sequence(s); may be repeated or comma-separated',
      (value: string, previous: string[] | undefined) => {
        const next = previous ? [...previous] : [];
        next.push(value);
        return next;
      }
    )
    .option('--include-tx-hashes', 'Include transaction hash references for selected operation records')
    .option('--json', 'Emit the report as JSON')
    .option('--output <path>', 'Write the report to the given file instead of stdout')
    .action((inputs: string[], options: LedgerOperationTypeDistributionCliOptions) => {
      try {
        if (!inputs || inputs.length === 0) {
          throw new Error('At least one transaction envelope XDR input is required.');
        }

        if (options.ledger !== undefined && inputs.length > 1) {
          throw new Error(
            'The --ledger option can only be used with a single input. Use --filter-ledger or per-input ledger association instead.'
          );
        }

        const resolvedInputs: ResolvedInput[] = inputs.map((input) =>
          readInput(input, options.ledger)
        );

        const filterTypes = parseFilterTypes(options.filterType);
        const filterLedgers = parseFilterLedgers(options.filterLedger);

        const analysisOptions: OperationTypeDistributionOptions = {
          groupByLedger: Boolean(options.groupByLedger),
          compare: Boolean(options.compare),
          filterTypes,
          filterLedgers,
          includeTransactionHashes: Boolean(options.includeTxHashes),
        };

        const report: OperationTypeDistributionReport = analyzeOperationTypeDistribution(
          resolvedInputs.map((input) => ({
            label: input.label,
            xdr: input.xdr,
            ledgerSequence: input.ledgerSequence,
          })),
          analysisOptions
        );

        const output = options.json
          ? formatOperationTypeDistributionReportJson(report)
          : formatOperationTypeDistributionReport(report);

        writeOutput(output, options.output);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`Error: ${message}\n`);
        process.exitCode = exitCodeForError(error);
      }
    });
}

export default registerLedgerOperationTypeDistributionCommand;