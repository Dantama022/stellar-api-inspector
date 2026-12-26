import { Command } from 'commander';
import { analyzeHorizonRateLimit, formatRateLimitReport } from '../../services/mk-horizon-rate-limit';
import { auditHorizonRedirects, formatRedirectAuditReport } from '../../services/mk-horizon-redirect-audit';
import { inspectLedgerEntryXdr, formatLedgerEntryReport } from '../../services/mk-ledger-entry-inspector';
import fs from 'fs';
import { diagnoseHorizonCache, formatCacheDiagnosticReport } from '../../services/mk-horizon-cache-diagnostics';
import { exitCodeForError, reportFindings } from '../exit-codes';

function emitMk(data: unknown, json: boolean | undefined, text: string): void {
  process.stdout.write((json ? JSON.stringify({ ok: true, data }, null, 2) : text) + '\n');
}

export function registerMakeemHorizonDiagCommands(program: Command): void {
  program
    .command('horizon-cache-diagnostics [endpoint]')
    .description('Inspect Horizon HTTP cache headers and freshness metadata (read-only)')
    .option('--repeat <n>', 'Number of samples (max 5)', '1')
    .option('--interval <ms>', 'Delay between samples in ms (min 1000)', '2000')
    .option('--timeout <ms>', 'Request timeout in ms', '10000')
    .option('-j, --json', 'Output raw JSON')
    .action(async (endpoint: string | undefined, o: { repeat: string; interval: string; timeout: string; json?: boolean }) => {
      const report = await diagnoseHorizonCache(endpoint ?? 'https://horizon-testnet.stellar.org/', {
        repeat: parseInt(o.repeat, 10) || 1,
        intervalMs: parseInt(o.interval, 10) || 2000,
        timeoutMs: parseInt(o.timeout, 10) || 10000,
      });
      emitMk(report, o.json, formatCacheDiagnosticReport(report));
    });

  program
    .command('horizon-rate-limit [endpoint]')
    .description('Analyze Horizon rate-limit responses and retry guidance (read-only)')
    .option('--requests <n>', 'Number of requests (max 10)', '1')
    .option('--delay <ms>', 'Delay between requests in ms (min 500)', '1000')
    .option('--timeout <ms>', 'Request timeout in ms', '10000')
    .option('-j, --json', 'Output raw JSON')
    .action(async (endpoint: string | undefined, o: { requests: string; delay: string; timeout: string; json?: boolean }) => {
      const report = await analyzeHorizonRateLimit(endpoint ?? 'https://horizon-testnet.stellar.org/', {
        requests: parseInt(o.requests, 10) || 1,
        delayMs: parseInt(o.delay, 10) || 1000,
        timeoutMs: parseInt(o.timeout, 10) || 10000,
      });
      emitMk(report, o.json, formatRateLimitReport(report));
    });

  program
    .command('horizon-redirect-audit <url>')
    .description('Audit Horizon HTTP redirect chain and canonicalization (read-only)')
    .option('--no-follow', 'Inspect the first response without following redirects')
    .option('--max-redirects <n>', 'Maximum redirect depth', '5')
    .option('--allow-cross-host', 'Follow redirects to a different host')
    .option('--timeout <ms>', 'Request timeout in ms', '10000')
    .option('-j, --json', 'Output raw JSON')
    .action(async (url: string, o: { follow: boolean; maxRedirects: string; allowCrossHost?: boolean; timeout: string; json?: boolean }) => {
      const report = await auditHorizonRedirects(url, {
        follow: o.follow,
        maxRedirects: parseInt(o.maxRedirects, 10) || 5,
        allowCrossHost: o.allowCrossHost,
        timeoutMs: parseInt(o.timeout, 10) || 10000,
      });
      emitMk(report, o.json, formatRedirectAuditReport(report));
    });

  program
    .command('ledger-entry-xdr <source>')
    .description('Decode and validate a LedgerEntry XDR offline (file path, or - for stdin)')
    .option('-j, --json', 'Output raw JSON')
    .action((source: string, o: { json?: boolean }) => {
      let input: string;
      try {
        input = fs.readFileSync(source === '-' ? 0 : source, 'utf8');
      } catch (e) {
        process.stderr.write(`Cannot read input: ${e instanceof Error ? e.message : String(e)}\n`);
        process.exit(exitCodeForError(e));
      }
      const report = inspectLedgerEntryXdr(input);
      emitMk(report, o.json, formatLedgerEntryReport(report));
      if (!report.valid) reportFindings('error');
    });
}
