import chalk from 'chalk';
import type { PreflightReport, PreflightSeverity } from '../services/transaction-preflight';

const SEVERITY_LABEL: Record<PreflightSeverity, string> = {
  error: chalk.red('ERROR'),
  warning: chalk.yellow('WARN'),
  info: chalk.cyan('INFO'),
  inconclusive: chalk.gray('INCONCLUSIVE'),
};

const SEVERITY_ORDER: PreflightSeverity[] = ['error', 'warning', 'inconclusive', 'info'];

export function formatTransactionPreflightReport(report: PreflightReport): string {
  const lines: string[] = [];
  lines.push(chalk.bold('Transaction Preflight Validation'));
  lines.push(`  Envelope:    ${report.envelopeType ?? 'undecodable'}`);
  if (report.hash) lines.push(`  Hash:        ${report.hash}`);
  if (report.sourceAccount) lines.push(`  Source:      ${report.sourceAccount}`);
  lines.push(`  Operations:  ${report.operationCount}`);
  lines.push(
    `  Network:     ${report.networkChecks === 'performed' ? 'read-only checks performed' : 'offline only (ledger-state checks inconclusive)'}`,
  );
  lines.push('');

  const sorted = [...report.findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  for (const f of sorted) {
    const op = f.operationType ? ` (${f.operationType})` : '';
    lines.push(`  ${SEVERITY_LABEL[f.severity]} [${f.component}${op}] ${f.code}: ${f.message}`);
    if (f.suggestion) lines.push(`      → ${f.suggestion}`);
  }
  if (sorted.length === 0) lines.push('  No findings.');

  const s = report.summary;
  lines.push('');
  lines.push(
    `  Summary: ${s.errors} error(s), ${s.warnings} warning(s), ${s.inconclusive} inconclusive, ${s.info} info`,
  );
  lines.push(
    report.valid
      ? chalk.green('  Result: no blocking construction errors found')
      : chalk.red('  Result: transaction has blocking construction errors'),
  );
  return lines.join('\n');
}
