/**
 * CLI command: Soroban storage cost projection.
 *
 * Can also be run on its own:
 *   npx ts-node src/cli/commands/storage-cost-projection.ts storage-cost-projection --help
 */

import fs from 'fs';
import { Command } from 'commander';
import { observeStorage } from '../../services/storage-cost-observation';
import {
  DEFAULT_LEDGER_CLOSE_SECONDS,
  parseProjectionInput,
  ProjectionFinding,
  projectStorageCosts,
  PROJECTION_SCHEMA_VERSION,
} from '../../services/storage-cost-projection';
import {
  formatStorageCostProjectionCsv,
  formatStorageCostProjectionJson,
  formatStorageCostProjectionReport,
} from '../../output/storage-cost-projection-report';
import { validateHorizonUrl } from '../../utils/urls';

const FORMATTERS = {
  table: formatStorageCostProjectionReport,
  json: formatStorageCostProjectionJson,
  csv: formatStorageCostProjectionCsv,
};

interface Options {
  input?: string;
  rpc?: string;
  keys?: string;
  simulate?: string;
  days?: string;
  intervalDays?: string;
  ledgerCloseSeconds?: string;
  extendTo?: string;
  extendThreshold?: string;
  persistentStrategy?: string;
  temporaryStrategy?: string;
  growthPercent?: string;
  newPersistentEntries?: string;
  newTemporaryEntries?: string;
  newEntryBytes?: string;
  format: string;
  json?: boolean;
  output?: string;
}

type Json = Record<string, any>;

function numberOption(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n)) throw new Error(`${flag} must be a number`);
  return n;
}

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Set defined values on `target`, creating nested objects along `path`. */
function assign(target: Json, path: string[], values: Json): void {
  const defined = Object.entries(values).filter(([, v]) => v !== undefined);
  if (defined.length === 0) return;
  let node = target;
  for (const key of path) {
    if (!isObject(node[key])) node[key] = {};
    node = node[key];
  }
  for (const [key, value] of defined) node[key] = value;
}

/** Combine the input file with command-line flags; flags win. */
function buildRawInput(contractIds: string[], o: Options): Json {
  let raw: Json = { schemaVersion: PROJECTION_SCHEMA_VERSION };
  if (o.input) {
    const parsed: unknown = JSON.parse(fs.readFileSync(o.input, 'utf8'));
    if (!isObject(parsed)) throw new Error(`${o.input} must contain a JSON object`);
    raw = parsed;
  }
  if (contractIds.length > 0) {
    raw.contractIds = [...new Set([...(raw.contractIds ?? []), ...contractIds])];
  }

  const closeSeconds = numberOption(o.ledgerCloseSeconds, '--ledger-close-seconds');
  const effectiveClose =
    closeSeconds ?? raw.assumptions?.ledgerCloseSeconds ?? DEFAULT_LEDGER_CLOSE_SECONDS;
  const ledgers = (value: string | undefined, flag: string) => {
    const days = numberOption(value, flag);
    if (days === undefined) return undefined;
    if (days <= 0) throw new Error(`${flag} must be greater than 0`);
    return Math.max(1, Math.round((days * 86_400) / effectiveClose));
  };
  assign(raw, ['assumptions'], {
    ledgerCloseSeconds: closeSeconds,
    horizonLedgers: ledgers(o.days, '--days'),
    intervalLedgers: ledgers(o.intervalDays, '--interval-days'),
  });
  for (const [durability, strategy, newEntries, flag] of [
    ['persistent', o.persistentStrategy, o.newPersistentEntries, '--new-persistent-entries'],
    ['temporary', o.temporaryStrategy, o.newTemporaryEntries, '--new-temporary-entries'],
  ] as const) {
    assign(raw, ['assumptions', 'extension', durability], {
      strategy,
      extendToLedgers: numberOption(o.extendTo, '--extend-to'),
      thresholdLedgers: numberOption(o.extendThreshold, '--extend-threshold'),
    });
    assign(raw, ['assumptions', 'growth', durability], {
      entryGrowthPercentPerInterval: numberOption(o.growthPercent, '--growth-percent'),
      newEntriesPerInterval: numberOption(newEntries, flag),
      newEntrySizeBytes: numberOption(o.newEntryBytes, '--new-entry-bytes'),
    });
  }
  return raw;
}

async function run(contractIds: string[], o: Options): Promise<string> {
  const format = o.json ? 'json' : o.format;
  if (!Object.prototype.hasOwnProperty.call(FORMATTERS, format)) {
    throw new Error('--format must be table, json or csv');
  }
  if (!o.input && contractIds.length === 0 && !o.keys && !o.simulate) {
    throw new Error('Provide a contract ID, --keys, --simulate or --input');
  }
  let input = parseProjectionInput(buildRawInput(contractIds, o));
  let findings: ProjectionFinding[] = [];

  if (o.rpc) {
    const url = validateHorizonUrl(o.rpc);
    if (!url.valid) throw new Error(url.error ?? 'Invalid RPC URL');
    ({ input, findings } = await observeStorage(input, {
      rpcUrl: o.rpc,
      keys: o.keys
        ?.split(',')
        .map((k) => k.trim())
        .filter(Boolean),
      simulateEnvelopeXdr: o.simulate,
    }));
  } else {
    // Contracts already covered by recorded entries can be replayed offline.
    const recorded = new Set(input.entries.map((e) => e.contractId));
    if (o.keys || o.simulate || input.contractIds.some((id) => !recorded.has(id))) {
      throw new Error('--rpc is required to inspect contracts, keys or a simulated footprint');
    }
  }
  return FORMATTERS[format as keyof typeof FORMATTERS](projectStorageCosts(input, findings));
}

export function registerStorageCostProjectionCommand(program: Command): void {
  program
    .command('storage-cost-projection [contractIds...]')
    .description(
      'Estimate future Soroban storage rent from observed entries and explicit assumptions (read-only)',
    )
    .option('-i, --input <path>', 'Versioned projection input JSON; flags override its assumptions')
    .option('-r, --rpc <url>', 'Soroban RPC endpoint; omit to work offline from --input')
    .option('--keys <xdrKeys>', 'Comma-separated base64 ledger keys to inspect')
    .option('--simulate <envelopeXdr>', 'Simulate this transaction and inspect its footprint')
    .option('--days <n>', 'Projection period in days (default: 90)')
    .option('--interval-days <n>', 'Reporting interval in days (default: 30)')
    .option('--ledger-close-seconds <s>', 'Assumed ledger close time (default: 5)')
    .option('--extend-to <ledgers>', 'TTL restored by each extension (default: 30 days)')
    .option('--extend-threshold <ledgers>', 'Extend when this TTL remains (default: 7 days)')
    .option('--persistent-strategy <s>', '"extend" or "none" (default: extend)')
    .option('--temporary-strategy <s>', '"extend" or "none" (default: none)')
    .option('--growth-percent <n>', 'Size growth of existing entries per interval (default: 0)')
    .option('--new-persistent-entries <n>', 'Persistent entries created per interval (default: 0)')
    .option('--new-temporary-entries <n>', 'Temporary entries created per interval (default: 0)')
    .option('--new-entry-bytes <n>', 'Size of each new entry')
    .option('-f, --format <format>', 'table, json or csv', 'table')
    .option('-j, --json', 'Shorthand for --format json')
    .option('-o, --output <path>', 'Save output to file')
    .action(async (contractIds: string[], options: Options) => {
      try {
        const text = await run(contractIds, options);
        if (options.output) {
          fs.writeFileSync(options.output, text.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
          process.stderr.write(`Output saved to ${options.output}\n`);
        } else {
          process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json || options.format === 'json') {
          process.stdout.write(
            `${JSON.stringify({ ok: false, error: message, code: 1 }, null, 2)}\n`,
          );
        } else {
          process.stderr.write(`Error: ${message}\n`);
        }
        process.exitCode = 1;
      }
    });
}

if (require.main === module) {
  const program = new Command();
  registerStorageCostProjectionCommand(program);
  void program.parseAsync(process.argv);
}
