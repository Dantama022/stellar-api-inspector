/**
 * ISSUE-333: CLI command for Stellar account home-domain DNS resolution inspection.
 */

import { Command } from 'commander';
import fs from 'fs';
import net from 'net';
import chalk from 'chalk';
import { outputJsonError } from '../../output/json';
import {
  DEFAULT_HOME_DOMAIN_DNS_TIMEOUT_MS,
  MAX_HOME_DOMAIN_DNS_TIMEOUT_MS,
  type HomeDomainDnsReport,
  inspectAccountHomeDomainDns,
  inspectHomeDomainDns,
} from '../../services/home-domain-dns-inspection';
import { formatHomeDomainDnsReport } from '../../output/home-domain-dns-report';
import { validateHorizonUrl, normalizeHorizonUrl } from '../../utils/urls';
import { ExitCode, exitCodeForError } from '../exit-codes';

function fail(message: string, json?: boolean, exitCode: number = ExitCode.INVALID_INPUT): never {
  if (json) outputJsonError(message, exitCode);
  process.stderr.write(`${chalk.red(message)}\n`);
  process.exit(exitCode);
}

function parseTimeout(value: string, json?: boolean): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > MAX_HOME_DOMAIN_DNS_TIMEOUT_MS) {
    fail(`--timeout must be an integer between 1 and ${MAX_HOME_DOMAIN_DNS_TIMEOUT_MS} (milliseconds).`, json);
  }
  return n;
}

export function registerHomeDomainDnsCommands(program: Command): void {
  program
    .command('home-domain-dns [domain]')
    .description(
      'Inspect DNS resolution (A, AAAA, CNAME) of a Stellar home domain, supplied directly or taken from an account (ISSUE-333)',
    )
    .option('-a, --account <id>', 'Fetch home_domain from this account via Horizon instead of supplying a domain')
    .option('--horizon <url>', 'Horizon server endpoint (used with --account)', 'https://horizon-testnet.stellar.org')
    .option(
      '-r, --resolver <ip>',
      'DNS resolver IP address to query (repeatable); system resolvers are used when omitted',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      '--timeout <ms>',
      'Timeout per DNS query in milliseconds',
      String(DEFAULT_HOME_DOMAIN_DNS_TIMEOUT_MS),
    )
    .option('-j, --json', 'Output raw JSON envelope')
    .option('-o, --output <path>', 'Save output to file')
    .action(
      async (
        domainArg: string | undefined,
        options: {
          account?: string;
          horizon: string;
          resolver: string[];
          timeout: string;
          json?: boolean;
          output?: string;
        },
      ) => {
        const timeoutMs = parseTimeout(options.timeout, options.json);

        for (const server of options.resolver) {
          if (!net.isIP(server)) {
            fail(`--resolver must be an IP address; got "${server}".`, options.json);
          }
        }

        if (domainArg && options.account) {
          fail('Provide either a domain or --account, not both.', options.json);
        }
        if (!domainArg && !options.account) {
          fail('Provide a home domain argument or --account <id>.', options.json);
        }

        const resolverServers = options.resolver.length > 0 ? options.resolver : undefined;

        let horizonUrl = '';
        if (options.account) {
          const check = validateHorizonUrl(options.horizon);
          if (!check.valid) fail(check.error ?? 'Invalid Horizon URL', options.json);
          horizonUrl = normalizeHorizonUrl(options.horizon);
        }

        let report: HomeDomainDnsReport;
        try {
          report = options.account
            ? await inspectAccountHomeDomainDns(options.account, horizonUrl, { resolverServers, timeoutMs })
            : await inspectHomeDomainDns(domainArg as string, { resolverServers, timeoutMs });
        } catch (err) {
          fail((err as Error).message, options.json, exitCodeForError(err));
        }

        const out = options.json
          ? JSON.stringify({ ok: true, data: report }, null, 2)
          : formatHomeDomainDnsReport(report);
        if (options.output) {
          // eslint-disable-next-line no-control-regex
          fs.writeFileSync(options.output, out.replace(/\u001b\[[0-9;]*m/g, ''), 'utf8');
          process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
        } else {
          process.stdout.write(out + '\n');
        }
      },
    );
}
