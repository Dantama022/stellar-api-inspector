/** Terminal output for the local integration environment (ISSUE-397). */

import chalk from 'chalk';
import { ServiceState, ServiceStatus } from '../services/local-net/probe';
import { RunReport, ScenarioResult, ScenarioStatus } from '../services/local-net/runner';

const SERVICE_MARKS: Record<ServiceState, string> = {
  available: chalk.green('✔'),
  unavailable: chalk.red('✖'),
  'wrong-network': chalk.red('✖'),
  disabled: chalk.gray('-'),
};

const SCENARIO_MARKS: Record<ScenarioStatus, string> = {
  passed: chalk.green('✔ passed    '),
  failed: chalk.red('✖ failed    '),
  blocked: chalk.yellow('○ blocked   '),
  incomplete: chalk.yellow('… incomplete'),
};

export function formatServices(services: ServiceStatus[]): string {
  const lines = [chalk.bold('Local services')];
  for (const s of services) {
    const version = s.version ? chalk.gray(` (${s.version.split('\n')[0]})`) : '';
    lines.push(
      `  ${SERVICE_MARKS[s.state]} ${s.service.padEnd(10)} ${s.state.padEnd(13)} ` +
        `${s.url ?? ''} ${s.detail}${version}`,
    );
    if (s.guidance) lines.push(chalk.yellow(`      → ${s.guidance}`));
  }
  return lines.join('\n');
}

export function formatScenario(result: ScenarioResult): string {
  const lines = [
    `  ${SCENARIO_MARKS[result.status]} ${result.id} ${chalk.gray(`${result.durationMs} ms`)}`,
  ];
  if (result.failure) {
    const { service, step, message } = result.failure;
    lines.push(`      service: ${service}`, `      step:    ${step}`);
    lines.push(chalk.red(`      ${message.trim().replace(/\n/g, '\n      ')}`));
  }
  if (result.blockedBy) lines.push(`      needs: ${result.blockedBy.join(', ')}`);
  return lines.join('\n');
}

const OUTCOMES: Record<RunReport['outcome'], string> = {
  passed: chalk.green('PASSED'),
  failed: chalk.red('FAILED'),
  'wrong-network': chalk.red('NOT RUN: an endpoint serves a different network'),
  'missing-dependencies': chalk.yellow('NOT FULLY RUN: required services are unavailable'),
  incomplete: chalk.yellow('INCOMPLETE: the run was interrupted'),
};

export function formatRunReport(report: RunReport): string {
  const { summary } = report;
  const lines = [
    chalk.bold('Local integration tests (not public network diagnostics)'),
    `  Network: ${report.networkPassphrase}`,
    `  Seed:    ${report.seed}`,
    '',
    formatServices(report.services),
    '',
    chalk.bold('Scenarios'),
    ...report.scenarios.map(formatScenario),
    '',
    `${summary.passed} passed, ${summary.failed} failed, ${summary.blocked} blocked, ` +
      `${summary.incomplete} incomplete (${summary.total} total, ${report.durationMs} ms)`,
  ];
  if (report.blockedConnections.length > 0) {
    lines.push(
      chalk.red(`Refused connections to other hosts: ${report.blockedConnections.join(', ')}`),
    );
  }
  if (report.cleanup) {
    lines.push(
      report.cleanup.error
        ? chalk.red(`Cleanup failed: ${report.cleanup.error}`)
        : `Cleanup: removed ${report.cleanup.removed.join(', ') || 'nothing'}`,
    );
  }
  lines.push(`Result: ${OUTCOMES[report.outcome]}`);
  return lines.join('\n');
}
