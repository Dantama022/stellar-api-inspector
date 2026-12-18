/**
 * ISSUE-333: DNS resolution inspector for Stellar account home domains (read-only).
 *
 * Reports DNS observations only: A, AAAA and CNAME records, CNAME chain shape and
 * resolution failures. It does NOT fetch or validate stellar.toml, check domain
 * ownership, or perform federation lookups.
 */

import dns from 'dns';
import net from 'net';
import { Horizon, StrKey } from '@stellar/stellar-sdk';

export type HomeDomainDnsSeverity = 'error' | 'warning' | 'info' | 'inconclusive';

export interface HomeDomainDnsFinding {
  code: string;
  severity: HomeDomainDnsSeverity;
  message: string;
}

/** Subset of dns.promises.Resolver used by the inspector (injectable for tests). */
export interface DnsResolverLike {
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  resolveCname(name: string): Promise<string[]>;
  getServers?(): string[];
  cancel?(): void;
}

export type HomeDomainDnsSource =
  | { type: 'domain'; value: string }
  | { type: 'account'; accountId: string; horizonUrl: string; homeDomain: string | null };

export interface HomeDomainDnsResolverInfo {
  source: 'system' | 'custom';
  servers: string[];
  timeoutMs: number;
}

export type HomeDomainDnsLookupKind = 'records' | 'empty' | 'nxdomain' | 'timeout' | 'failure';

export interface HomeDomainDnsLookup {
  type: 'A' | 'AAAA' | 'CNAME';
  outcome: HomeDomainDnsLookupKind;
  count: number;
  code?: string;
}

export interface HomeDomainCnameHop {
  from: string;
  to: string;
}

export interface HomeDomainDnsReport {
  source: HomeDomainDnsSource;
  domain: string | null;
  resolver: HomeDomainDnsResolverInfo;
  lookups: HomeDomainDnsLookup[];
  records: { A: string[]; AAAA: string[] };
  recordTypesReturned: Array<'A' | 'AAAA' | 'CNAME'>;
  cnameChain: HomeDomainCnameHop[];
  chainTerminal: string | null;
  findings: HomeDomainDnsFinding[];
  summary: { errors: number; warnings: number; info: number; inconclusive: number };
  status: 'ok' | 'failed' | 'inconclusive';
  limitation: string;
  inspectedAt: string;
}

export const DEFAULT_HOME_DOMAIN_DNS_TIMEOUT_MS = 5000;
export const MAX_HOME_DOMAIN_DNS_TIMEOUT_MS = 60000;
/** Stellar account home_domain is limited to 32 bytes on-chain. */
export const STELLAR_HOME_DOMAIN_MAX_BYTES = 32;
const MAX_CNAME_HOPS = 8;

export const HOME_DOMAIN_DNS_LIMITATION =
  'DNS observations only: successful resolution does not prove Stellar domain ownership, stellar.toml availability or validity, or federation behavior.';

export interface InspectHomeDomainDnsOptions {
  /** Optional resolver IP addresses; system resolvers are used when omitted. */
  resolverServers?: string[];
  /** Per-query timeout in milliseconds. */
  timeoutMs?: number;
  /** Injected resolver (tests). */
  resolver?: DnsResolverLike;
  /** Source metadata override (used by account-based inspection). */
  source?: HomeDomainDnsSource;
}

export type NormalizeHomeDomainResult = { ok: true; domain: string } | { ok: false; error: string };

/** Normalizes a home domain input to a lowercase bare hostname, or explains why it is malformed. */
export function normalizeHomeDomain(input: string): NormalizeHomeDomainResult {
  if (typeof input !== 'string' || input.trim().length === 0) {
    return { ok: false, error: 'Home domain is empty.' };
  }
  const trimmed = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return { ok: false, error: `Home domain must be a bare hostname; remove the URL scheme from "${trimmed}".` };
  }
  if (/[\s/?#@:]/.test(trimmed)) {
    return {
      ok: false,
      error: `Home domain must be a bare hostname without paths, ports, credentials or whitespace: "${trimmed}".`,
    };
  }

  let domain = trimmed.toLowerCase();
  if (domain.endsWith('.')) domain = domain.slice(0, -1);
  if (net.isIP(domain)) {
    return { ok: false, error: `IP address literals are not valid home domains: "${domain}".` };
  }
  if (domain.length > 253) {
    return { ok: false, error: 'Home domain exceeds 253 characters.' };
  }
  const labels = domain.split('.');
  if (labels.length < 2) {
    return { ok: false, error: `Home domain must be a fully qualified name with at least one dot: "${domain}".` };
  }
  for (const label of labels) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return {
        ok: false,
        error: `Invalid hostname label "${label}" in "${domain}": use ASCII letters, digits and hyphens (encode internationalized names as punycode).`,
      };
    }
  }
  return { ok: true, domain };
}

class LookupTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`DNS lookup timed out after ${timeoutMs} ms`);
  }
}

interface LookupResult {
  kind: HomeDomainDnsLookupKind;
  values: string[];
  code?: string;
  message?: string;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LookupTimeoutError(timeoutMs)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Runs one DNS query with a hard deadline and classifies the outcome. */
async function lookup(query: () => Promise<string[]>, timeoutMs: number): Promise<LookupResult> {
  try {
    const values = await withTimeout(query(), timeoutMs);
    return values.length > 0 ? { kind: 'records', values } : { kind: 'empty', values: [] };
  } catch (err) {
    if (err instanceof LookupTimeoutError) return { kind: 'timeout', values: [] };
    const code = (err as NodeJS.ErrnoException | undefined)?.code ?? 'UNKNOWN';
    const message = err instanceof Error ? err.message : String(err);
    if (code === 'ENOTFOUND') return { kind: 'nxdomain', values: [], code, message };
    if (code === 'ENODATA') return { kind: 'empty', values: [], code, message };
    if (code === 'ETIMEOUT' || code === 'ETIMEDOUT') return { kind: 'timeout', values: [], code, message };
    return { kind: 'failure', values: [], code, message };
  }
}

function normalizeDnsName(name: string): string {
  return name.replace(/\.$/, '').toLowerCase();
}

function systemServers(): string[] {
  try {
    return new dns.Resolver().getServers();
  } catch {
    return [];
  }
}

function describeResolver(options: InspectHomeDomainDnsOptions, timeoutMs: number): HomeDomainDnsResolverInfo {
  if (options.resolverServers?.length) {
    return { source: 'custom', servers: [...options.resolverServers], timeoutMs };
  }
  const servers = options.resolver ? (options.resolver.getServers?.() ?? []) : systemServers();
  return { source: 'system', servers, timeoutMs };
}

function createResolver(servers: string[] | undefined, timeoutMs: number): dns.promises.Resolver {
  // tries: 1 keeps the worst-case duration per query predictable.
  const resolver = new dns.promises.Resolver({ timeout: timeoutMs, tries: 1 });
  if (servers?.length) resolver.setServers(servers);
  return resolver;
}

async function walkCnameChain(
  resolver: DnsResolverLike,
  name: string,
  timeoutMs: number,
  findings: HomeDomainDnsFinding[],
): Promise<{ hops: HomeDomainCnameHop[]; firstOutcome: LookupResult; loop: boolean; terminal: string }> {
  const hops: HomeDomainCnameHop[] = [];
  const seen = new Set<string>([name]);
  let current = name;
  let loop = false;
  let firstOutcome: LookupResult | undefined;

  for (;;) {
    const outcome = await lookup(() => resolver.resolveCname(current), timeoutMs);
    firstOutcome ??= outcome;

    if (outcome.kind === 'records') {
      const target = normalizeDnsName(outcome.values[0]);
      hops.push({ from: current, to: target });
      if (seen.has(target)) {
        loop = true;
        findings.push({
          code: 'CNAME_LOOP',
          severity: 'error',
          message: `CNAME chain loops back to "${target}"; resolution cannot be completed.`,
        });
        break;
      }
      if (hops.length >= MAX_CNAME_HOPS) {
        findings.push({
          code: 'CNAME_CHAIN_TOO_LONG',
          severity: 'error',
          message: `CNAME chain exceeds ${MAX_CNAME_HOPS} hops; resolution cannot be completed.`,
        });
        break;
      }
      seen.add(target);
      current = target;
      continue;
    }

    if (outcome.kind === 'timeout') {
      findings.push({
        code: 'CNAME_LOOKUP_TIMEOUT',
        severity: 'inconclusive',
        message: `CNAME lookup for "${current}" timed out after ${timeoutMs} ms; the chain may be incomplete.`,
      });
    } else if (outcome.kind === 'failure') {
      findings.push({
        code: 'CNAME_LOOKUP_FAILED',
        severity: 'error',
        message: `CNAME lookup for "${current}" failed${outcome.code ? ` (${outcome.code})` : ''}.`,
      });
    } else if (outcome.kind === 'nxdomain' && hops.length > 0) {
      findings.push({
        code: 'CNAME_TARGET_NXDOMAIN',
        severity: 'error',
        message: `CNAME target "${current}" does not exist (NXDOMAIN); the chain cannot be completed.`,
      });
    }
    break;
  }

  return {
    hops,
    firstOutcome: firstOutcome ?? { kind: 'empty', values: [] },
    loop,
    terminal: current,
  };
}

function summarize(findings: HomeDomainDnsFinding[]) {
  const s = { errors: 0, warnings: 0, info: 0, inconclusive: 0 };
  for (const f of findings) {
    if (f.severity === 'error') s.errors++;
    else if (f.severity === 'warning') s.warnings++;
    else if (f.severity === 'info') s.info++;
    else s.inconclusive++;
  }
  return s;
}

function buildReport(parts: {
  source: HomeDomainDnsSource;
  domain: string | null;
  resolver: HomeDomainDnsResolverInfo;
  lookups?: HomeDomainDnsLookup[];
  records?: { A: string[]; AAAA: string[] };
  cnameChain?: HomeDomainCnameHop[];
  chainTerminal?: string | null;
  cnameTypeReturned?: boolean;
  findings: HomeDomainDnsFinding[];
}): HomeDomainDnsReport {
  const records = parts.records ?? { A: [], AAAA: [] };
  const recordTypesReturned: HomeDomainDnsReport['recordTypesReturned'] = [];
  if (records.A.length > 0) recordTypesReturned.push('A');
  if (records.AAAA.length > 0) recordTypesReturned.push('AAAA');
  if (parts.cnameTypeReturned) recordTypesReturned.push('CNAME');

  const summary = summarize(parts.findings);
  const status: HomeDomainDnsReport['status'] =
    summary.errors > 0 ? 'failed' : summary.inconclusive > 0 ? 'inconclusive' : 'ok';

  return {
    source: parts.source,
    domain: parts.domain,
    resolver: parts.resolver,
    lookups: parts.lookups ?? [],
    records,
    recordTypesReturned,
    cnameChain: parts.cnameChain ?? [],
    chainTerminal: parts.chainTerminal ?? null,
    findings: parts.findings,
    summary,
    status,
    limitation: HOME_DOMAIN_DNS_LIMITATION,
    inspectedAt: new Date().toISOString(),
  };
}

/** Resolves A, AAAA and CNAME records for a home domain and classifies DNS-level findings. */
export async function inspectHomeDomainDns(
  domainInput: string,
  options: InspectHomeDomainDnsOptions = {},
): Promise<HomeDomainDnsReport> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOME_DOMAIN_DNS_TIMEOUT_MS;
  const source: HomeDomainDnsSource = options.source ?? { type: 'domain', value: domainInput };
  const resolverInfo = describeResolver(options, timeoutMs);
  const findings: HomeDomainDnsFinding[] = [];

  const normalized = normalizeHomeDomain(domainInput);
  if (!normalized.ok) {
    findings.push({ code: 'INVALID_HOSTNAME', severity: 'error', message: normalized.error });
    return buildReport({ source, domain: null, resolver: resolverInfo, findings });
  }
  const domain = normalized.domain;

  if (Buffer.byteLength(domain, 'utf8') > STELLAR_HOME_DOMAIN_MAX_BYTES) {
    findings.push({
      code: 'HOME_DOMAIN_TOO_LONG',
      severity: 'warning',
      message: `Domain is ${Buffer.byteLength(domain, 'utf8')} bytes; Stellar home_domain values are limited to ${STELLAR_HOME_DOMAIN_MAX_BYTES} bytes.`,
    });
  }

  const ownResolver = !options.resolver;
  const resolver: DnsResolverLike =
    options.resolver ?? createResolver(options.resolverServers, timeoutMs);
  try {
    const [a, aaaa, cname] = await Promise.all([
      lookup(() => resolver.resolve4(domain), timeoutMs),
      lookup(() => resolver.resolve6(domain), timeoutMs),
      walkCnameChain(resolver, domain, timeoutMs, findings),
    ]);

    const records = { A: a.values, AAAA: aaaa.values };
    const addressCount = a.values.length + aaaa.values.length;

    const lookups: HomeDomainDnsLookup[] = [
      { type: 'A', outcome: a.kind, count: a.values.length, ...(a.code ? { code: a.code } : {}) },
      { type: 'AAAA', outcome: aaaa.kind, count: aaaa.values.length, ...(aaaa.code ? { code: aaaa.code } : {}) },
      {
        type: 'CNAME',
        outcome: cname.firstOutcome.kind,
        count: cname.hops.length,
        ...(cname.firstOutcome.code ? { code: cname.firstOutcome.code } : {}),
      },
    ];

    if (a.kind === 'nxdomain' || aaaa.kind === 'nxdomain') {
      findings.push({
        code: 'DOMAIN_NOT_FOUND',
        severity: 'error',
        message: `Domain "${domain}" does not exist (NXDOMAIN).`,
      });
    }
    for (const [type, result] of [
      ['A', a],
      ['AAAA', aaaa],
    ] as const) {
      if (result.kind === 'timeout') {
        findings.push({
          code: 'LOOKUP_TIMEOUT',
          severity: 'inconclusive',
          message: `${type} lookup for "${domain}" timed out after ${timeoutMs} ms.`,
        });
      } else if (result.kind === 'failure') {
        findings.push({
          code: 'RESOLVER_FAILURE',
          severity: 'error',
          message: `${type} lookup for "${domain}" failed${result.code ? ` (${result.code})` : ''}${result.message ? `: ${result.message}` : ''}.`,
        });
      }
    }
    if (a.kind === 'empty') {
      findings.push({
        code: 'NO_A_RECORDS',
        severity: 'warning',
        message: `No A records returned for "${domain}".`,
      });
    }
    if (aaaa.kind === 'empty') {
      findings.push({
        code: 'NO_AAAA_RECORDS',
        severity: 'info',
        message: `No AAAA records returned for "${domain}".`,
      });
    }
    if (addressCount > 1) {
      findings.push({
        code: 'MULTIPLE_ADDRESSES',
        severity: 'info',
        message: `${addressCount} address records resolved for "${domain}".`,
      });
    }

    const hasLookupProblem = [a, aaaa].some((r) => r.kind === 'nxdomain' || r.kind === 'timeout' || r.kind === 'failure');
    if (addressCount === 0 && !hasLookupProblem) {
      findings.push({
        code: 'NO_ADDRESS_RECORDS',
        severity: 'error',
        message: `No A or AAAA records returned for "${domain}"; clients cannot resolve this home domain.`,
      });
    }

    if (cname.hops.length > 0 && addressCount === 0 && !cname.loop && !hasLookupProblem) {
      findings.push({
        code: 'CNAME_CHAIN_INCOMPLETE',
        severity: 'error',
        message: `CNAME chain ends at "${cname.terminal}", which returned no A or AAAA records.`,
      });
    }

    return buildReport({
      source,
      domain,
      resolver: resolverInfo,
      lookups,
      records,
      cnameChain: cname.hops,
      chainTerminal: cname.hops.length > 0 ? cname.terminal : null,
      cnameTypeReturned: cname.hops.length > 0,
      findings,
    });
  } finally {
    if (ownResolver) resolver.cancel?.();
  }
}

/** Loads the home_domain published on an account through Horizon. */
export async function fetchAccountHomeDomain(accountId: string, horizonUrl: string): Promise<string | null> {
  const server = new Horizon.Server(horizonUrl);
  const account = await server.accounts().accountId(accountId).call();
  return typeof account.home_domain === 'string' && account.home_domain ? account.home_domain : null;
}

/** Extracts an account's published home domain via Horizon and inspects its DNS resolution. */
export async function inspectAccountHomeDomainDns(
  accountId: string,
  horizonUrl: string,
  options: Omit<InspectHomeDomainDnsOptions, 'source'> = {},
): Promise<HomeDomainDnsReport> {
  if (!StrKey.isValidEd25519PublicKey(accountId)) {
    throw new Error(`Invalid account ID: "${accountId}".`);
  }
  const homeDomain = await fetchAccountHomeDomain(accountId, horizonUrl);
  const source: HomeDomainDnsSource = { type: 'account', accountId, horizonUrl, homeDomain };
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOME_DOMAIN_DNS_TIMEOUT_MS;

  if (!homeDomain) {
    return buildReport({
      source,
      domain: null,
      resolver: describeResolver(options, timeoutMs),
      findings: [
        {
          code: 'NO_HOME_DOMAIN',
          severity: 'inconclusive',
          message: 'Account has no home_domain; DNS resolution cannot be inspected.',
        },
      ],
    });
  }

  return inspectHomeDomainDns(homeDomain, { ...options, source });
}
