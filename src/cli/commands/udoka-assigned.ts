import { Command } from 'commander';
import fs from 'fs';
import { bucketGrowth, bucketHashAudit, ledgerFreshness, reconcileLedgerEntries } from '../../services/udoka-assigned-audits';

const json = (path: string): unknown => JSON.parse(fs.readFileSync(path, 'utf8'));
const emit = (value: unknown, raw?: boolean): void => process.stdout.write((raw ? JSON.stringify({ ok: true, data: value }, null, 2) : JSON.stringify(value, null, 2)) + '\n');

export function registerUdokaAssignedCommands(program: Command): void {
  program.command('rpc-ledger-freshness <snapshot>').option('--reference <n>').option('--max-age <seconds>', 'Freshness threshold', '60').option('-j, --json').action((snapshot: string, options: { reference?: string; maxAge: string; json?: boolean }) => emit(ledgerFreshness(json(snapshot), options.reference ? Number(options.reference) : undefined, Number(options.maxAge)), options.json));
  program.command('core-bucket-hash-audit <metadata>').option('-j, --json').action((metadata: string, options: { json?: boolean }) => emit(bucketHashAudit(json(metadata)), options.json));
  program.command('rpc-ledger-entries <response>').option('-j, --json').action((response: string, options: { json?: boolean }) => emit(reconcileLedgerEntries(json(response)), options.json));
  program.command('core-bucket-growth <directory>').option('--previous <path>').option('-j, --json').action((directory: string, options: { previous?: string; json?: boolean }) => emit(bucketGrowth(directory, options.previous ? json(options.previous) : undefined), options.json));
}
