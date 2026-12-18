import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import { QuorumValidatorMonitorReport } from '../services/quorum-validator-monitor';

function statusColor(status: string): string {
  switch (status) {
    case 'ok':
      return chalk.green(status.toUpperCase());
    case 'warning':
      return chalk.yellow(status.toUpperCase());
    case 'degraded':
      return chalk.red(status.toUpperCase());
    default:
      return chalk.gray(status.toUpperCase());
  }
}

function participationStatusColor(status: string): string {
  switch (status) {
    case 'active':
      return chalk.green(status);
    case 'inactive':
      return chalk.yellow(status);
    case 'unobserved':
      return chalk.red(status);
    default:
      return chalk.gray(status);
  }
}

export function formatQuorumValidatorMonitorReport(report: QuorumValidatorMonitorReport): string {
  let text = `\n${chalk.bold('=== Quorum Availability and Validator Participation Monitor ===')}\n`;
  text += `${chalk.cyan('Status:')} ${statusColor(report.status)}\n`;

  if (report.observationWindowRounds !== null) {
    text += `${chalk.cyan('Observation window:')} ${report.observationWindowRounds} round(s)\n`;
  } else {
    text += `${chalk.cyan('Observation window:')} ${chalk.gray('unavailable')}\n`;
  }

  text += `${chalk.cyan('Read-only:')} Yes; nothing was submitted or modified.\n`;

  if (report.validators.length > 0) {
    text += `\n${chalk.bold.cyan('--- Validator Participation ---')}\n`;
    text += formatTable([
      ['Public Key', 'Alias', 'Participation Rate', 'Status'],
      ...report.validators.map((v) => [
        v.publicKey.length > 20 ? v.publicKey.slice(0, 10) + '…' + v.publicKey.slice(-10) : v.publicKey,
        v.alias ?? '-',
        v.participationRate !== null
          ? `${(v.participationRate * 100).toFixed(1)}%`
          : 'unknown',
        participationStatusColor(v.status),
      ]),
    ]);
  }

  if (report.slices.length > 0) {
    text += `\n${chalk.bold.cyan('--- Quorum Slice Availability ---')}\n`;
    text += formatTable([
      ['Threshold', 'Total Validators', 'Active', 'Threshold Met'],
      ...report.slices.map((s) => [
        String(s.threshold),
        String(s.totalValidators),
        String(s.activeValidators),
        s.thresholdMet ? chalk.green('yes') : chalk.red('no'),
      ]),
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  for (const f of report.findings) text += `  - ${f}\n`;

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  - ${l}\n`;

  return text;
}
