import chalk from 'chalk';
import type { CompatReport, CompatStatus } from '../services/sdk-serialization-compat';

const STATUS_LABEL: Record<CompatStatus, string> = {
  pass: chalk.green('PASS'),
  mismatch: chalk.red('MISMATCH'),
  'decode-error': chalk.red('DECODE-ERROR'),
  unsupported: chalk.gray('UNSUPPORTED'),
};

export function formatSdkSerializationCompatReport(report: CompatReport): string {
  const lines: string[] = [chalk.bold('SDK Transaction Serialization Compatibility'), ''];
  lines.push('  SDK matrix:');
  for (const sdk of report.sdks) {
    lines.push(
      sdk.available
        ? `    ${sdk.id}: ${sdk.version ?? 'unknown version'} (${sdk.module})`
        : `    ${sdk.id}: ${chalk.yellow('unavailable')} (${sdk.module}) ${sdk.error ?? ''}`,
    );
  }
  if (report.fixtureErrors.length > 0) {
    lines.push('', chalk.red('  Invalid fixtures (not executed):'));
    for (const e of report.fixtureErrors) lines.push(`    ${e}`);
  }
  lines.push('');
  for (const r of report.results) {
    lines.push(`  ${STATUS_LABEL[r.status]} ${r.fixtureId} @ ${r.sdk} ${r.sdkVersion}`);
    if (r.status !== 'pass') for (const d of r.details) lines.push(`      - ${d}`);
  }
  const s = report.summary;
  lines.push(
    '',
    `  ${s.fixtures} fixture(s): ${s.pass} pass, ${s.mismatch} mismatch, ${s['decode-error']} decode error, ${s.unsupported} unsupported`,
    report.ok ? chalk.green('  Result: compatible') : chalk.red('  Result: compatibility failures'),
  );
  return lines.join('\n');
}
