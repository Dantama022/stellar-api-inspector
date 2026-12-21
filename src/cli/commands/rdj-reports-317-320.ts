import { Command } from 'commander';
import fs from 'fs';
import { outputJsonError } from '../../output/json';
import { decodeLedgers, LedgerTxArtifact, parseLedgerTxArtifacts } from '../../services/rdj-ledger-tx-core';
import { analyzeSourceActivity, formatSourceActivity } from '../../services/rdj-source-account-distribution';
import { analyzeMemoDistribution, formatMemoDistribution } from '../../services/rdj-memo-distribution';
import { analyzeEnvelopeTypes, formatEnvelopeTypes } from '../../services/rdj-envelope-type-distribution';
import { analyzeFeeDistribution, formatFeeDistribution } from '../../services/rdj-fee-distribution';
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

function load(files: string[]): LedgerTxArtifact[] {
  return files.flatMap((f) => parseLedgerTxArtifacts(fs.readFileSync(f, 'utf8')));
}

export function registerRdjReports317320(program: Command): void {
  program
    .command('ledger-fee-distribution <artifactFiles...>')
    .description('Fee distribution across ledger transaction artifacts ({ledger, transactions:[envelopeXdr | {envelope, feeCharged}]} JSON)')
    .requiredOption('--network-passphrase <passphrase>', 'Network passphrase used to decode envelopes')
    .option('--ledger <n>', 'Only include this ledger sequence', (v) => parseInt(v, 10))
    .option('--hash <txHash>', 'Only include this transaction hash')
    .option('--ranges <list>', 'Comma-separated ascending range boundaries in stroops', (v) => v.split(',').map(Number))
    .option('--outlier-threshold <percent>', 'Flag transactions at or above this share of total fees', (v) => parseFloat(v))
    .option('--json', 'Output JSON')
    .action((files: string[], o) =>
      run(
        o.json,
        () => analyzeFeeDistribution(decodeLedgers(load(files), o.networkPassphrase, { ledger: o.ledger }), { boundaries: o.ranges, outlierThresholdPercent: o.outlierThreshold, hash: o.hash }),
        formatFeeDistribution,
      ),
    );

  program
    .command('ledger-source-activity <artifactFiles...>')
    .description('Transaction source account activity distribution across ledger artifacts')
    .requiredOption('--network-passphrase <passphrase>', 'Network passphrase used to decode envelopes')
    .option('--ledger <n>', 'Only include this ledger sequence', (v) => parseInt(v, 10))
    .option('--account <publicKey>', 'Only report this source account')
    .option('--top <n>', 'Limit accounts per ledger', (v) => parseInt(v, 10))
    .option('--json', 'Output JSON')
    .action((files: string[], o) =>
      run(o.json, () => analyzeSourceActivity(decodeLedgers(load(files), o.networkPassphrase, { ledger: o.ledger }), { top: o.top, account: o.account }), formatSourceActivity),
    );

  program
    .command('ledger-memo-distribution <artifactFiles...>')
    .description('Memo type and value distribution across ledger artifacts (raw values hidden by default)')
    .requiredOption('--network-passphrase <passphrase>', 'Network passphrase used to decode envelopes')
    .option('--ledger <n>', 'Only include this ledger sequence', (v) => parseInt(v, 10))
    .option('--memo-type <type>', 'Only include this memo type (none, text, id, hash, return)')
    .option('--value-mode <mode>', 'fingerprint (default), redacted or raw', 'fingerprint')
    .option('--top <n>', 'Limit value rows per ledger', (v) => parseInt(v, 10))
    .option('--json', 'Output JSON')
    .action((files: string[], o) =>
      run(o.json, () => analyzeMemoDistribution(decodeLedgers(load(files), o.networkPassphrase, { ledger: o.ledger }), { valueMode: o.valueMode, memoType: o.memoType, top: o.top }), formatMemoDistribution),
    );

  program
    .command('ledger-envelope-types <artifactFiles...>')
    .description('Transaction envelope type distribution across ledger artifacts')
    .requiredOption('--network-passphrase <passphrase>', 'Network passphrase used to decode envelopes')
    .option('--ledger <n>', 'Only include this ledger sequence', (v) => parseInt(v, 10))
    .option('--envelope-type <type>', 'Only include this outer envelope type')
    .option('--include-hashes', 'Include transaction hashes per envelope type')
    .option('--json', 'Output JSON')
    .action((files: string[], o) =>
      run(o.json, () => analyzeEnvelopeTypes(decodeLedgers(load(files), o.networkPassphrase, { ledger: o.ledger }), { envelopeType: o.envelopeType, includeHashes: o.includeHashes }), formatEnvelopeTypes),
    );
}
