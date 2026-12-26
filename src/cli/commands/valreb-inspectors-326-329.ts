import { Command } from 'commander';
import fs from 'fs';
import { outputJsonError } from '../../output/json';
import { formatPreconditions, inspectPreconditions } from '../../services/valreb-tx-preconditions';
import { formatStrKeyInspections, inspectStrKeys } from '../../services/valreb-strkey-inspector';
import { formatAuthPreimage, inspectAuthPreimage } from '../../services/valreb-auth-preimage';
import {
  analyzeOperationSources,
  formatOperationSources,
  parseLedgerArtifacts,
} from '../../services/valreb-op-source-distribution';
import { exitCodeForError } from '../exit-codes';

function run<T>(json: boolean | undefined, fn: () => T, fmt: (d: T) => string): void {
  try {
    const data = fn();
    process.stdout.write(json ? JSON.stringify({ ok: true, data }, null, 2) + '\n' : fmt(data) + '\n');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (json) outputJsonError(msg, exitCodeForError(e));
    else process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = exitCodeForError(e);
  }
}

export function registerValrebInspectors326329(program: Command): void {
  program
    .command('tx-preconditions <envelopeXdr>')
    .description('Inspect transaction preconditions (time, ledger, min sequence, extra signers) offline')
    .option('--reference-timestamp <unix>', 'Optional snapshot timestamp for estimate checks', (v) => parseInt(v, 10))
    .option('--reference-ledger <n>', 'Optional snapshot ledger for estimate checks', (v) => parseInt(v, 10))
    .option('--json', 'Output JSON')
    .action((xdrStr: string, o) =>
      run(o.json, () => inspectPreconditions(xdrStr, { timestamp: o.referenceTimestamp, ledger: o.referenceLedger }), formatPreconditions),
    );

  program
    .command('strkey-inspect <values...>')
    .description('Offline StrKey validation and decoding (secret seeds are rejected and never decoded)')
    .option('--json', 'Output JSON')
    .action((values: string[], o) => run(o.json, () => inspectStrKeys(values), formatStrKeyInspections));

  program
    .command('auth-preimage <envelopeXdr>')
    .description('Explain the transaction signature preimage and hash for an envelope (read-only)')
    .requiredOption('--network-passphrase <passphrase>', 'Network passphrase used for hashing')
    .option('--json', 'Output JSON')
    .action((xdrStr: string, o) =>
      run(o.json, () => inspectAuthPreimage(xdrStr, o.networkPassphrase), formatAuthPreimage),
    );

  program
    .command('op-source-distribution <artifactFiles...>')
    .description('Operation source account distribution across ledger artifacts ({ledger, transactions:[envelopeXdr]} JSON)')
    .requiredOption('--network-passphrase <passphrase>', 'Network passphrase used to decode envelopes')
    .option('--account <publicKey>', 'Only report this effective source account')
    .option('--ledger <n>', 'Only include this ledger sequence', (v) => parseInt(v, 10))
    .option('--json', 'Output JSON')
    .action((files: string[], o) =>
      run(
        o.json,
        () =>
          analyzeOperationSources(
            files.flatMap((f) => parseLedgerArtifacts(fs.readFileSync(f, 'utf8'))),
            o.networkPassphrase,
            { account: o.account, ledger: o.ledger },
          ),
        formatOperationSources,
      ),
    );
}
