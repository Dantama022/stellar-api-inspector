/**
 * ISSUE-330: Human-readable formatter for the account signer key type and weight inspector.
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import {
  type SignerEntry,
  type SignerInspectionReport,
  type SignerReportStatus,
  type SignerDiagnostic,
} from '../services/account-signer-inspection';

function statusColor(status: SignerReportStatus): string {
  switch (status) {
    case 'ok':
      return chalk.green(status.toUpperCase());
    case 'warning':
      return chalk.yellow(status.toUpperCase());
    case 'error':
      return chalk.red(status.toUpperCase());
    case 'inconclusive':
      return chalk.gray(status.toUpperCase());
  }
}

function statusLabel(status: SignerEntry['status']): string {
  switch (status) {
    case 'decoded':
      return chalk.green('decoded');
    case 'unknown':
      return chalk.yellow('unknown type (not decoded)');
    case 'malformed':
      return chalk.red('malformed');
  }
}

function severityIcon(severity: SignerDiagnostic['severity']): string {
  switch (severity) {
    case 'error':
      return chalk.red('✗');
    case 'warning':
      return chalk.yellow('⚠');
    case 'info':
      return chalk.cyan('ℹ');
  }
}

function valueOrDash(value: string | number | null): string {
  return value === null ? chalk.gray('—') : String(value);
}

/** Shows the declared type alongside 'unknown' so unsupported representations stay identifiable. */
function keyTypeLabel(signer: SignerEntry): string {
  return signer.keyType === 'unknown' && signer.declaredType
    ? `unknown (${signer.declaredType})`
    : signer.keyType;
}

function decodedDetail(signer: SignerEntry): string {
  const d = signer.decoded;
  if (!d) return chalk.gray('not decoded');
  switch (d.kind) {
    case 'ed25519_public_key':
      return `public key ${d.publicKey}`;
    case 'preauth_tx':
      return `pre-authorized transaction hash ${d.hashHex} (underlying transaction not checked)`;
    case 'sha256_hash':
      return `hash-X SHA-256 hash ${d.hashHex} (preimage not checked)`;
    case 'ed25519_signed_payload':
      return `signer ${d.publicKey}, payload ${d.payloadLength} byte(s): ${d.payloadHex}`;
  }
}

export function formatSignerInspectionReport(report: SignerInspectionReport): string {
  let text = `\n${chalk.bold.green('=== Account Signer Key Types and Weights ===')}\n\n`;

  // ── Overview ────────────────────────────────────────────────────────────
  text += formatTable([
    ['Field', 'Value'],
    ['Account', report.accountId],
    ['Source', report.source === 'horizon' ? `Horizon (${report.horizonUrl ?? 'unknown'})` : 'Saved account response'],
    ['Generated At', report.generatedAt],
    ['Status', statusColor(report.status)],
    ['Signer Count', String(report.signerCount)],
  ]);

  // ── Counts by key type ──────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Signers by Key Type ---')}\n`;
  text += formatTable([
    ['Key Type', 'Count'],
    ...Object.entries(report.countsByKeyType).map(([type, count]) => [type, String(count)]),
  ]);

  // ── Signers ─────────────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Signers ---')}\n`;
  if (report.signers.length === 0) {
    text += chalk.gray('  No signers.\n');
  } else {
    text += formatTable([
      ['#', 'Key Type', 'Encoded Key', 'Weight', 'Status'],
      ...report.signers.map((s) => [
        String(s.index),
        keyTypeLabel(s),
        valueOrDash(s.encodedKey),
        valueOrDash(s.weight),
        statusLabel(s.status),
      ]),
    ]);

    const detailed = report.signers.filter((s) => s.decoded || s.issues.length > 0);
    if (detailed.length > 0) {
      text += `\n${chalk.bold.cyan('--- Signer Details ---')}\n`;
      for (const s of detailed) {
        text += `  #${s.index} [${s.keyType}] ${decodedDetail(s)}\n`;
        if (s.sponsor) text += `     sponsor: ${s.sponsor}\n`;
        for (const issue of s.issues) {
          text += `     ${chalk.yellow('⚠')} ${issue}\n`;
        }
      }
    }
  }

  // ── Diagnostics ─────────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Diagnostics ---')}\n`;
  if (report.diagnostics.length === 0) {
    text += chalk.green('  No diagnostics.\n');
  } else {
    for (const d of report.diagnostics) {
      text += `  ${severityIcon(d.severity)} ${chalk.bold(d.code)}\n`;
      text += `     ${d.message}\n\n`;
    }
  }

  text += chalk.gray(`\n${report.scopeNote}\n`);
  text += chalk.gray(
    'This report is read-only. It does not evaluate thresholds or signer quorum, and it does not request or display secret keys.\n',
  );

  return text;
}
