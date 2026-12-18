import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import { CoreShutdownDiagnosticsReport } from '../services/stellar-core-shutdown-diagnostics';

function statusColor(status: string): string {
  switch (status) {
    case 'healthy':
      return chalk.green(status.toUpperCase());
    case 'warning':
      return chalk.yellow(status.toUpperCase());
    case 'abnormal':
      return chalk.red(status.toUpperCase());
    default:
      return chalk.gray(status.toUpperCase());
  }
}

function passedColor(passed: boolean | null): string {
  if (passed === true) return chalk.green('pass');
  if (passed === false) return chalk.red('fail');
  return chalk.gray('n/a');
}

export function formatCoreShutdownDiagnosticsReport(
  report: CoreShutdownDiagnosticsReport,
): string {
  let text = `\n${chalk.bold('=== Stellar Core Graceful Shutdown and Restart Readiness Diagnostics ===')}\n`;
  text += `${chalk.cyan('Status:')} ${statusColor(report.status)}\n`;
  text += `${chalk.cyan('Read-only:')} Yes; nothing was stopped, restarted, signalled, or modified.\n`;

  // Process evidence summary
  if (report.processEvidence) {
    const pe = report.processEvidence;
    text += `\n${chalk.bold.cyan('--- Process Evidence ---')}\n`;
    text += `  Running: ${pe.processRunning ? chalk.red('yes') : chalk.green('no')}\n`;
    if (pe.pid !== undefined) text += `  PID: ${pe.pid}\n`;
    if (pe.exitCode !== undefined) text += `  Exit code: ${pe.exitCode === 0 ? chalk.green('0') : chalk.red(String(pe.exitCode))}\n`;
    if (pe.terminationSignal) text += `  Signal: ${pe.terminationSignal}\n`;
  }

  // Service manager summary
  if (report.serviceManagerStatus) {
    const svc = report.serviceManagerStatus;
    text += `\n${chalk.bold.cyan('--- Service Manager Status ---')}\n`;
    text += `  Manager: ${svc.manager}\n`;
    text += `  Active: ${svc.active ? chalk.red('yes') : chalk.green('no')}\n`;
    if (svc.restartCount !== undefined)
      text += `  Restart count: ${svc.restartCount > 3 ? chalk.yellow(String(svc.restartCount)) : String(svc.restartCount)}\n`;
    if (svc.rawStatus) text += `  Raw status: ${svc.rawStatus}\n`;
  }

  // Log events
  if (report.logEvents.length > 0) {
    text += `\n${chalk.bold.cyan('--- Relevant Log Events ---')}\n`;
    text += formatTable([
      ['Timestamp', 'Kind', 'Line (truncated)'],
      ...report.logEvents.map((e) => [
        e.timestamp ?? '-',
        e.kind,
        e.line.length > 80 ? e.line.slice(0, 77) + '…' : e.line,
      ]),
    ]);
  }

  // Readiness checks
  if (report.checks.length > 0) {
    text += `\n${chalk.bold.cyan('--- Readiness Checks ---')}\n`;
    text += formatTable([
      ['Check', 'Available', 'Result', 'Detail'],
      ...report.checks.map((c) => [
        c.name,
        c.available ? 'yes' : chalk.gray('no'),
        passedColor(c.passed),
        c.detail ?? '-',
      ]),
    ]);
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  for (const f of report.findings) text += `  - ${f}\n`;

  text += `\n${chalk.bold.cyan('--- Limitations ---')}\n`;
  for (const l of report.limitations) text += `  - ${l}\n`;

  return text;
}
