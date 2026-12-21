import fs from 'fs';
import { Command } from 'commander';
import { auditMigrationCompatibility, formatMigrationAuditText } from '../../services/freezyyy-db-migration-compat';
import { exitCodeForError } from '../exit-codes';

/** Reads JSON files only; never opens a database or applies migrations. */
export function registerFreezyyyDbMigrationCommands(program: Command): void {
  program
    .command('freezyyy-db-migration-audit <snapshotFile>')
    .description('Read-only compatibility audit of exported Stellar Core DB schema metadata')
    .requiredOption('--core-version <version>', 'Target Stellar Core version')
    .requiredOption('--rules <file>', 'JSON array of release migration rules taken from Stellar Core definitions')
    .option('-j, --json', 'Output JSON')
    .action((snapshotFile: string, options: { coreVersion: string; rules: string; json?: boolean }) => {
      try {
        const snapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
        const rules = JSON.parse(fs.readFileSync(options.rules, 'utf8'));
        if (!Array.isArray(rules)) throw new Error('rules file must be a JSON array');
        const audit = auditMigrationCompatibility(snapshot, options.coreVersion, rules);
        process.stdout.write(options.json ? `${JSON.stringify(audit, null, 2)}\n` : `${formatMigrationAuditText(audit)}\n`);
      } catch (err) {
        process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(exitCodeForError(err));
      }
    });
}
