import nock from 'nock';
import { StrKey } from '@stellar/stellar-sdk';
import {
  DnsResolverLike,
  inspectAccountHomeDomainDns,
  inspectHomeDomainDns,
  normalizeHomeDomain,
} from '../src/services/home-domain-dns-inspection';

type Entry = string[] | Error | 'hang';
type Table = Record<string, Entry>;

const dnsError = (code: string) => Object.assign(new Error(`${code} test`), { code });

function query(table: Table | undefined, name: string): Promise<string[]> {
  const entry = table?.[name] ?? dnsError('ENODATA');
  if (entry === 'hang') return new Promise<string[]>(() => undefined);
  if (entry instanceof Error) return Promise.reject(entry);
  return Promise.resolve(entry);
}

/** Deterministic resolver double: missing names answer ENODATA; 'hang' never settles. */
function fakeResolver(tables: { A?: Table; AAAA?: Table; CNAME?: Table }): DnsResolverLike {
  return {
    resolve4: (name) => query(tables.A, name),
    resolve6: (name) => query(tables.AAAA, name),
    resolveCname: (name) => query(tables.CNAME, name),
    getServers: () => ['192.0.2.53'],
  };
}

const codes = (r: { findings: { code: string }[] }) => r.findings.map((f) => f.code);
const ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));

describe('normalizeHomeDomain', () => {
  it('lowercases and strips a trailing dot', () => {
    expect(normalizeHomeDomain('  Example.COM. ')).toEqual({ ok: true, domain: 'example.com' });
  });

  it.each([
    ['', 'empty'],
    ['https://example.com', 'scheme'],
    ['example.com/path', 'path'],
    ['example.com:8443', 'port'],
    ['exa mple.com', 'whitespace'],
    ['bad_label.example.com', 'underscore'],
    ['-bad.example.com', 'leading hyphen'],
    ['a..example.com', 'empty label'],
    ['localhost', 'single label'],
    ['192.0.2.1', 'IP literal'],
  ])('rejects malformed input (%s: %s)', (input) => {
    const result = normalizeHomeDomain(input);
    expect(result.ok).toBe(false);
  });
});

describe('inspectHomeDomainDns', () => {
  it('reports valid A records without inventing AAAA or CNAME data', async () => {
    const report = await inspectHomeDomainDns('example.com', {
      resolver: fakeResolver({ A: { 'example.com': ['192.0.2.10'] } }),
    });

    expect(report.domain).toBe('example.com');
    expect(report.records).toEqual({ A: ['192.0.2.10'], AAAA: [] });
    expect(report.recordTypesReturned).toEqual(['A']);
    expect(report.cnameChain).toEqual([]);
    expect(report.status).toBe('ok');
    expect(codes(report)).toEqual(['NO_AAAA_RECORDS']);
    expect(report.limitation).toMatch(/does not prove Stellar domain ownership/);
  });

  it('reports valid AAAA records', async () => {
    const report = await inspectHomeDomainDns('example.com', {
      resolver: fakeResolver({ AAAA: { 'example.com': ['2001:db8::1'] } }),
    });

    expect(report.records.AAAA).toEqual(['2001:db8::1']);
    expect(report.recordTypesReturned).toEqual(['AAAA']);
    expect(report.status).toBe('ok');
    expect(codes(report)).toEqual(['NO_A_RECORDS']);
  });

  it('represents a CNAME chain accurately', async () => {
    const report = await inspectHomeDomainDns('www.example.com', {
      resolver: fakeResolver({
        A: { 'www.example.com': ['192.0.2.20'] },
        AAAA: { 'www.example.com': ['2001:db8::20'] },
        CNAME: { 'www.example.com': ['cdn.example.net.'] },
      }),
    });

    expect(report.cnameChain).toEqual([{ from: 'www.example.com', to: 'cdn.example.net' }]);
    expect(report.chainTerminal).toBe('cdn.example.net');
    expect(report.recordTypesReturned).toEqual(['A', 'AAAA', 'CNAME']);
    expect(report.status).toBe('ok');
  });

  it('reports multiple resolved addresses', async () => {
    const report = await inspectHomeDomainDns('example.com', {
      resolver: fakeResolver({
        A: { 'example.com': ['192.0.2.1', '192.0.2.2'] },
        AAAA: { 'example.com': ['2001:db8::1', '2001:db8::2'] },
      }),
    });

    expect(report.records.A).toHaveLength(2);
    expect(report.records.AAAA).toHaveLength(2);
    expect(codes(report)).toContain('MULTIPLE_ADDRESSES');
    expect(report.status).toBe('ok');
  });

  it('flags nonexistent domains as failed with NXDOMAIN classification', async () => {
    const report = await inspectHomeDomainDns('nope.example.com', {
      resolver: fakeResolver({
        A: { 'nope.example.com': dnsError('ENOTFOUND') },
        AAAA: { 'nope.example.com': dnsError('ENOTFOUND') },
      }),
    });

    expect(report.status).toBe('failed');
    expect(codes(report)).toEqual(['DOMAIN_NOT_FOUND']);
    expect(report.lookups.find((l) => l.type === 'A')?.outcome).toBe('nxdomain');
  });

  it('flags domains without applicable address records', async () => {
    const report = await inspectHomeDomainDns('empty.example.com', {
      resolver: fakeResolver({}),
    });

    expect(report.status).toBe('failed');
    expect(report.recordTypesReturned).toEqual([]);
    expect(codes(report)).toEqual(expect.arrayContaining(['NO_A_RECORDS', 'NO_AAAA_RECORDS', 'NO_ADDRESS_RECORDS']));
  });

  it('rejects malformed hostnames before any DNS query', async () => {
    const resolver = fakeResolver({ A: { 'bad_name.example.com': ['192.0.2.1'] } });
    const spy = jest.spyOn(resolver, 'resolve4');

    const report = await inspectHomeDomainDns('bad_name.example.com', { resolver });

    expect(report.domain).toBeNull();
    expect(report.status).toBe('failed');
    expect(codes(report)).toEqual(['INVALID_HOSTNAME']);
    expect(report.lookups).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('reports lookup timeouts as inconclusive and never blocks indefinitely', async () => {
    const report = await inspectHomeDomainDns('slow.example.com', {
      timeoutMs: 20,
      resolver: fakeResolver({ A: { 'slow.example.com': 'hang' } }),
    });

    expect(report.resolver.timeoutMs).toBe(20);
    expect(report.lookups.find((l) => l.type === 'A')?.outcome).toBe('timeout');
    expect(codes(report)).toContain('LOOKUP_TIMEOUT');
    expect(codes(report)).not.toContain('NO_ADDRESS_RECORDS');
    expect(report.status).toBe('inconclusive');
  });

  it('classifies resolver failures such as SERVFAIL', async () => {
    const report = await inspectHomeDomainDns('example.com', {
      resolver: fakeResolver({ A: { 'example.com': dnsError('ESERVFAIL') } }),
    });

    expect(codes(report)).toContain('RESOLVER_FAILURE');
    expect(report.status).toBe('failed');
  });

  it('detects CNAME loops', async () => {
    const report = await inspectHomeDomainDns('a.example.com', {
      resolver: fakeResolver({
        CNAME: { 'a.example.com': ['b.example.com'], 'b.example.com': ['a.example.com'] },
      }),
    });

    expect(codes(report)).toContain('CNAME_LOOP');
    expect(report.status).toBe('failed');
  });

  it('detects CNAME targets that do not exist', async () => {
    const report = await inspectHomeDomainDns('www.example.com', {
      resolver: fakeResolver({
        CNAME: { 'www.example.com': ['gone.example.net'], 'gone.example.net': dnsError('ENOTFOUND') },
      }),
    });

    expect(codes(report)).toEqual(expect.arrayContaining(['CNAME_TARGET_NXDOMAIN', 'CNAME_CHAIN_INCOMPLETE']));
    expect(report.status).toBe('failed');
  });

  it('warns when the domain exceeds the 32-byte on-chain home_domain limit', async () => {
    const domain = `${'a'.repeat(30)}.example.com`;
    const report = await inspectHomeDomainDns(domain, {
      resolver: fakeResolver({ A: { [domain]: ['192.0.2.1'] } }),
    });

    expect(codes(report)).toContain('HOME_DOMAIN_TOO_LONG');
  });

  it('produces JSON-serializable output', async () => {
    const report = await inspectHomeDomainDns('example.com', {
      resolver: fakeResolver({ A: { 'example.com': ['192.0.2.10'] } }),
    });

    const parsed = JSON.parse(JSON.stringify({ ok: true, data: report }));
    expect(parsed.ok).toBe(true);
    expect(parsed.data.domain).toBe('example.com');
    expect(parsed.data.records.A).toEqual(['192.0.2.10']);
    expect(parsed.data.summary).toEqual(expect.objectContaining({ errors: 0 }));
  });
});

describe('inspectAccountHomeDomainDns', () => {
  afterEach(() => nock.cleanAll());

  it('extracts the published home domain through Horizon and inspects it', async () => {
    nock('https://horizon.example.test')
      .get(`/accounts/${ACCOUNT}`)
      .reply(200, { account_id: ACCOUNT, home_domain: 'example.org' });

    const report = await inspectAccountHomeDomainDns(ACCOUNT, 'https://horizon.example.test', {
      resolver: fakeResolver({ A: { 'example.org': ['192.0.2.30'] } }),
    });

    expect(report.source).toEqual({
      type: 'account',
      accountId: ACCOUNT,
      horizonUrl: 'https://horizon.example.test',
      homeDomain: 'example.org',
    });
    expect(report.domain).toBe('example.org');
    expect(report.records.A).toEqual(['192.0.2.30']);
  });

  it('reports an inconclusive result when the account has no home domain', async () => {
    nock('https://horizon.example.test').get(`/accounts/${ACCOUNT}`).reply(200, { account_id: ACCOUNT });

    const report = await inspectAccountHomeDomainDns(ACCOUNT, 'https://horizon.example.test', {
      resolver: fakeResolver({}),
    });

    expect(report.domain).toBeNull();
    expect(report.status).toBe('inconclusive');
    expect(codes(report)).toEqual(['NO_HOME_DOMAIN']);
    expect(report.lookups).toEqual([]);
  });

  it('rejects an invalid account ID before contacting Horizon', async () => {
    await expect(
      inspectAccountHomeDomainDns('not-an-account', 'https://horizon.example.test'),
    ).rejects.toThrow('Invalid account ID');
  });
});
