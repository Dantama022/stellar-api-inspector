/**
 * ISSUE-333: Human-readable formatter for the home-domain DNS resolution inspection.
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type { HomeDomainDnsReport } from '../services/home-domain-dns-inspection';

function describeSource(report: HomeDomainDnsReport): string {
  const s = report.source;
  return s.type === 'domain'
    ? `Supplied domain ${s.value}`
    : `Account ${s.accountId} via ${s.horizonUrl} (home_domain: ${s.homeDomain ?? 'none'})`;
}

export function formatHomeDomainDnsReport(report: HomeDomainDnsReport): string {
  const statusColor =
    report.status === 'ok' ? chalk.green : report.status === 'failed' ? chalk.red : chalk.yellow;

  let text = `\n${chalk.bold.green('=== Stellar Home Domain DNS Resolution Inspector ===')}\n\n`;
  text += formatTable([
    ['Field', 'Value'],
    ['Source', describeSource(report)],
    ['Domain', report.domain ?? chalk.red('(invalid)')],
    ['Resolver', `${report.resolver.source}${report.resolver.servers.length ? ` (${report.resolver.servers.join(', ')})` : ''}`],
    ['Timeout per query', `${report.resolver.timeoutMs} ms`],
    ['Record types returned', report.recordTypesReturned.join(', ') || '-'],
    ['Status', statusColor(report.status.toUpperCase())],
  ]);

  if (report.lookups.length > 0) {
    text += `\n${chalk.bold.cyan('--- Lookups ---')}\n`;
    text += formatTable([
      ['Type', 'Outcome', 'Count', 'Code'],
      ...report.lookups.map((l) => [l.type, l.outcome, String(l.count), l.code ?? '-']),
    ]);
  }

  if (report.records.A.length > 0 || report.records.AAAA.length > 0) {
    text += `\n${chalk.bold.cyan('--- Resolved Addresses ---')}\n`;
    text += formatTable([
      ['Type', 'Address'],
      ...report.records.A.map((ip) => ['A', ip]),
      ...report.records.AAAA.map((ip) => ['AAAA', ip]),
    ]);
  }

  if (report.cnameChain.length > 0) {
    text += `\n${chalk.bold.cyan('--- CNAME Chain ---')}\n`;
    text += formatTable([
      ['From', 'To'],
      ...report.cnameChain.map((h) => [h.from, h.to]),
    ]);
    text += `Terminal name: ${report.chainTerminal ?? '-'}\n`;
  }

  text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
  if (report.findings.length === 0) {
    text += `${chalk.green('No DNS findings.')}\n`;
  } else {
    const colorFor = (severity: string) =>
      severity === 'error'
        ? chalk.red
        : severity === 'warning'
          ? chalk.yellow
          : severity === 'inconclusive'
            ? chalk.magenta
            : chalk.cyan;
    text += formatTable([
      ['Severity', 'Code', 'Message'],
      ...report.findings.map((f) => [colorFor(f.severity)(f.severity), f.code, f.message]),
    ]);
  }

  text += `\n${chalk.gray(report.limitation)}\n`;
  return text;
}
