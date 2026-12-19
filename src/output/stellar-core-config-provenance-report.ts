/**
 * Human-readable formatter for the Stellar Core configuration provenance
 * report (ISSUE-312).
 *
 * Pure function — no I/O, no side effects.
 */

import chalk from 'chalk';
import { formatTable } from '../utils/formatters';
import type {
  ConfigProvenanceReport,
  ProvenanceSource,
  ProvenanceStatus,
  SettingProvenance,
} from '../services/stellar-core-config-provenance';

function statusCell(status: ProvenanceStatus): string {
  switch (status) {
    case 'single-source':
      return chalk.green('single-source');
    case 'verified-override':
      return chalk.blue('verified-override');
    case 'unresolved':
      return chalk.yellow('unresolved');
  }
}

function sourceLabel(source: ProvenanceSource): string {
  return `${source.kind} ${source.path}`;
}

function effectiveCell(setting: SettingProvenance): string {
  if (setting.effectiveSource) return sourceLabel(setting.effectiveSource);
  return chalk.gray('cannot be determined');
}

function valueCell(definition: SettingProvenance['definitions'][number]): string {
  if (definition.redacted) return chalk.gray('<redacted>');
  if (definition.value !== undefined) return definition.value;
  return chalk.gray('<hidden; use --show-values>');
}

export function formatConfigProvenanceReport(report: ConfigProvenanceReport): string {
  let text = `\n${chalk.bold.green('=== Stellar Core Configuration Provenance Report ===')}\n\n`;

  // ── Overview ────────────────────────────────────────────────────────────
  text += `${chalk.bold.cyan('--- Overview ---')}\n`;
  text += formatTable([
    ['Property', 'Value'],
    ['Sources Read', String(report.summary.sourcesRead)],
    ['Settings Reported', String(report.summary.totalSettings)],
    ['Single-Source', String(report.summary.singleSourceSettings)],
    ['Verified Overrides', String(report.summary.verifiedOverrideSettings)],
    [
      'Unresolved',
      report.summary.unresolvedSettings > 0 ? chalk.yellow(String(report.summary.unresolvedSettings)) : '0',
    ],
    ['Redacted Definitions', String(report.summary.redactedDefinitions)],
    ['Section Filter', report.filter.section ?? chalk.gray('none')],
    ['Key Filter', report.filter.key ?? chalk.gray('none')],
    ['Values Shown', report.filter.showValues ? 'non-sensitive only' : chalk.gray('no (default)')],
  ]);

  // ── Sources ─────────────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Sources ---')}\n`;
  const sourceRows: string[][] = [['Order', 'Kind', 'Path', 'Entries', 'Malformed Lines']];
  for (const s of report.sources) {
    sourceRows.push([
      String(s.order + 1),
      s.kind,
      s.path,
      String(s.parsedEntryCount),
      s.malformedLines.length > 0 ? chalk.yellow(String(s.malformedLines.length)) : '0',
    ]);
  }
  text += formatTable(sourceRows);

  for (const s of report.sources) {
    if (s.malformedLines.length === 0) continue;
    text += chalk.yellow(`  Malformed lines in ${s.path}:\n`);
    for (const line of s.malformedLines) {
      text += `    ${line}\n`;
    }
  }

  // ── Settings ────────────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Settings ---')}\n`;
  if (report.settings.length === 0) {
    text += chalk.gray('  No settings matched the supplied filters.\n');
  } else {
    const rows: string[][] = [['Setting', 'Status', 'Effective Source', 'Definitions']];
    for (const setting of report.settings) {
      const definitions = setting.definitions
        .map((d) => `${sourceLabel(d.source)} line ${d.line} = ${valueCell(d)}`)
        .join('\n');
      rows.push([setting.name, statusCell(setting.status), effectiveCell(setting), definitions]);
    }
    text += formatTable(rows);
  }

  // ── Overrides ───────────────────────────────────────────────────────────
  const overrides = report.settings.filter((s) => s.status === 'verified-override');
  if (overrides.length > 0) {
    text += `\n${chalk.bold.cyan('--- Verified Overrides ---')}\n`;
    for (const setting of overrides) {
      const overridden = setting.overriddenSources.map(sourceLabel).join(', ');
      text += `${chalk.bold(setting.name)}: ${sourceLabel(setting.effectiveSource!)} overrides ${overridden}\n`;
    }
  }

  // ── Notes ───────────────────────────────────────────────────────────────
  text += `\n${chalk.bold.cyan('--- Notes ---')}\n`;
  for (const n of report.notes) {
    text += `${chalk.gray('•')} ${n}\n`;
  }

  // ── Scope disclaimer ────────────────────────────────────────────────────
  text += `\n${chalk.gray(report.scope.description)}\n`;

  return text;
}
