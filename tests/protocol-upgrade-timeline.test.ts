import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { xdr } from '@stellar/stellar-sdk';
import {
  analyzeProtocolTimeline,
  inspectProtocolUpgradeTimelineOffline,
  inspectProtocolUpgradeTimelineOnline,
  parseOfflineHeaderRecords,
  parseProtocolReleaseDataset,
  fetchProtocolLedgerRecords,
} from '../src/services/protocol-upgrade-timeline';

const rec = (sequence: number, protocolVersion: number) => ({
  sequence,
  protocol_version: protocolVersion,
});

const versionRun = (from: number, to: number, protocolVersion: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => rec(from + i, protocolVersion));

function buildHeaderXdr(ledgerSeq: number, ledgerVersion: number): string {
  const scp = new xdr.StellarValue({
    txSetHash: Buffer.alloc(32, 1),
    closeTime: xdr.Uint64.fromString('1700000000'),
    upgrades: [],
    ext: new xdr.StellarValueExt(xdr.StellarValueType.stellarValueBasic() as any),
  } as any);
  const h = new xdr.LedgerHeader({
    ledgerVersion,
    previousLedgerHash: Buffer.alloc(32, 2),
    scpValue: scp,
    txSetResultHash: Buffer.alloc(32, 3),
    bucketListHash: Buffer.alloc(32, 4),
    ledgerSeq,
    totalCoins: xdr.Int64.fromString('1000'),
    feePool: xdr.Int64.fromString('5'),
    inflationSeq: 0,
    idPool: xdr.Uint64.fromString('9'),
    baseFee: 100,
    baseReserve: 5000000,
    maxTxSetSize: 1000,
    skipList: [Buffer.alloc(32), Buffer.alloc(32), Buffer.alloc(32), Buffer.alloc(32)],
    ext: new xdr.LedgerHeaderExt(0),
  } as any);
  return h.toXDR().toString('base64');
}

describe('analyzeProtocolTimeline', () => {
  it('reports a single protocol version without transitions', () => {
    const r = analyzeProtocolTimeline(versionRun(10, 14, 21), 10, 14);
    expect(r.segments).toEqual([{ protocolVersion: 21, startSequence: 10, endSequence: 14, ledgerCount: 5 }]);
    expect(r.transitions).toEqual([]);
    expect(r.coverage.complete).toBe(true);
    expect(r.coverage.coverageRatio).toBe(1);
  });

  it('confirms a transition at the first ledger observed on the new version', () => {
    const r = analyzeProtocolTimeline([...versionRun(1, 3, 20), ...versionRun(4, 6, 21)], 1, 6);
    expect(r.segments.map((s) => s.protocolVersion)).toEqual([20, 21]);
    expect(r.transitions).toEqual([
      {
        fromProtocolVersion: 20,
        toProtocolVersion: 21,
        status: 'confirmed',
        transitionSequence: 4,
        lastSequenceOnFromVersion: 3,
        firstSequenceOnToVersion: 4,
        releaseMetadata: null,
      },
    ]);
  });

  it('does not invent a transition point across missing ledgers', () => {
    const records = [...versionRun(1, 3, 20), ...versionRun(7, 9, 21)];
    const r = analyzeProtocolTimeline(records, 1, 9);
    expect(r.transitions).toHaveLength(1);
    expect(r.transitions[0]).toMatchObject({
      status: 'unresolved',
      transitionSequence: null,
      lastSequenceOnFromVersion: 3,
      firstSequenceOnToVersion: 7,
    });
    expect(r.coverage.missingRanges).toEqual([{ fromSequence: 4, toSequence: 6, ledgerCount: 3 }]);
    expect(r.coverage.complete).toBe(false);
    expect(r.warnings.join('\n')).toMatch(/unresolved/);
  });

  it('splits segments at gaps but does not report a transition for an unchanged version', () => {
    const r = analyzeProtocolTimeline([...versionRun(1, 3, 21), ...versionRun(7, 9, 21)], 1, 9);
    expect(r.segments).toHaveLength(2);
    expect(r.transitions).toEqual([]);
  });

  it('ignores identical duplicates and excludes conflicting duplicates', () => {
    const duplicate = analyzeProtocolTimeline(
      [rec(1, 20), rec(1, 20), rec(2, 20), rec(3, 21)],
      1,
      3,
    );
    expect(duplicate.coverage.duplicateRecordCount).toBe(1);
    expect(duplicate.coverage.conflictingSequences).toEqual([]);
    expect(duplicate.transitions[0]).toMatchObject({ status: 'confirmed', transitionSequence: 3 });

    const conflict = analyzeProtocolTimeline([rec(1, 20), rec(2, 20), rec(2, 21), rec(3, 21)], 1, 3);
    expect(conflict.coverage.conflictingSequences).toEqual([2]);
    expect(conflict.coverage.missingLedgerCount).toBe(1);
    expect(conflict.transitions[0]).toMatchObject({
      status: 'unresolved',
      transitionSequence: null,
      lastSequenceOnFromVersion: 1,
      firstSequenceOnToVersion: 3,
    });
  });

  it('produces the same result for shuffled input and flags the ordering', () => {
    const sorted = [...versionRun(1, 3, 20), ...versionRun(4, 6, 21)];
    const shuffled = [sorted[4], sorted[0], sorted[5], sorted[2], sorted[1], sorted[3]];
    const a = analyzeProtocolTimeline(sorted, 1, 6);
    const b = analyzeProtocolTimeline(shuffled, 1, 6);
    expect(b.segments).toEqual(a.segments);
    expect(b.transitions).toEqual(a.transitions);
    expect(b.coverage.outOfOrderInput).toBe(true);
    expect(a.coverage.outOfOrderInput).toBe(false);
  });

  it('counts out-of-range records without using them', () => {
    const r = analyzeProtocolTimeline([...versionRun(1, 3, 20), rec(99, 21)], 1, 3);
    expect(r.coverage.outOfRangeRecordCount).toBe(1);
    expect(r.transitions).toEqual([]);
  });

  it('skips invalid records with an actionable warning', () => {
    const r = analyzeProtocolTimeline([rec(1, 20), { sequence: 'abc', protocol_version: 20 }, null, rec(2, 20)], 1, 2);
    expect(r.coverage.invalidRecordCount).toBe(2);
    expect(r.coverage.complete).toBe(true);
    expect(r.warnings[0]).toMatch(/2 record\(s\) skipped as invalid; first problem at record index 1: missing or invalid sequence/);
  });

  it('reports an empty input as fully missing rather than fabricating transitions', () => {
    const r = analyzeProtocolTimeline([], 1, 3);
    expect(r.coverage.observedLedgerCount).toBe(0);
    expect(r.coverage.missingLedgerCount).toBe(3);
    expect(r.segments).toEqual([]);
    expect(r.transitions).toEqual([]);
  });

  it('decodes header_xdr records with the Stellar SDK LedgerHeader definition', () => {
    const r = analyzeProtocolTimeline(
      [
        { header_xdr: buildHeaderXdr(7, 21) },
        { header_xdr: buildHeaderXdr(8, 22) },
      ],
      7,
      8,
    );
    expect(r.segments).toEqual([
      { protocolVersion: 21, startSequence: 7, endSequence: 7, ledgerCount: 1 },
      { protocolVersion: 22, startSequence: 8, endSequence: 8, ledgerCount: 1 },
    ]);
    expect(r.transitions[0]).toMatchObject({ transitionSequence: 8, status: 'confirmed' });
  });

  it('rejects header_xdr whose sequence disagrees with the record', () => {
    const r = analyzeProtocolTimeline([{ sequence: 9, header_xdr: buildHeaderXdr(7, 21) }], 7, 7);
    expect(r.coverage.invalidRecordCount).toBe(1);
    expect(r.warnings.join('\n')).toMatch(/does not match header_xdr ledgerSeq 7/);
  });

  it('validates the requested range and maximum size', () => {
    expect(() => analyzeProtocolTimeline([], 5, 4)).toThrow(/greater than or equal to the start sequence/);
    expect(() => analyzeProtocolTimeline([], 0, 4)).toThrow(/positive integer ledger sequence/);
    expect(() => analyzeProtocolTimeline([], 1, 10, { maxRange: 5 })).toThrow(/exceeds the maximum of 5/);
  });

  it('enriches only transitions whose new version exists in the reference dataset', () => {
    const dataset = parseProtocolReleaseDataset(
      JSON.stringify({
        source: 'fixture-release-table',
        datasetVersion: '2026.1',
        releases: [{ protocolVersion: 21, name: 'Fixture Release 21' }],
      }),
    );
    const r = analyzeProtocolTimeline(
      [...versionRun(1, 2, 20), ...versionRun(3, 4, 21), ...versionRun(5, 6, 22)],
      1,
      6,
      { releaseDataset: dataset },
    );
    expect(r.metadataSource).toEqual({ source: 'fixture-release-table', datasetVersion: '2026.1' });
    expect(r.transitions[0].releaseMetadata).toEqual({
      protocolVersion: 21,
      name: 'Fixture Release 21',
      source: 'fixture-release-table',
      datasetVersion: '2026.1',
    });
    expect(r.transitions[1].releaseMetadata).toBeNull();
  });

  it('leaves release metadata null when no dataset is supplied', () => {
    const r = analyzeProtocolTimeline([...versionRun(1, 1, 20), ...versionRun(2, 2, 21)], 1, 2);
    expect(r.metadataSource).toBeNull();
    expect(r.transitions[0].releaseMetadata).toBeNull();
  });
});

describe('offline input parsing', () => {
  it('accepts a JSON array or a Horizon ledgers page', () => {
    expect(parseOfflineHeaderRecords(JSON.stringify([rec(1, 20)]))).toEqual([rec(1, 20)]);
    expect(parseOfflineHeaderRecords(JSON.stringify({ _embedded: { records: [rec(2, 21)] } }))).toEqual([rec(2, 21)]);
  });

  it('produces actionable errors for empty, malformed or unsupported input', () => {
    expect(() => parseOfflineHeaderRecords('   ')).toThrow(/Offline input is empty/);
    expect(() => parseOfflineHeaderRecords('{not json')).toThrow(/not valid JSON/);
    expect(() => parseOfflineHeaderRecords(JSON.stringify({ foo: 1 }))).toThrow(/must be a JSON array/);
  });

  it('reads an exported file and labels the source', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'protocol-timeline-'));
    const file = path.join(dir, 'headers.json');
    fs.writeFileSync(file, JSON.stringify([...versionRun(1, 2, 20), ...versionRun(3, 4, 21)]));
    const r = inspectProtocolUpgradeTimelineOffline(file, 1, 4);
    expect(r.source).toEqual({ type: 'file', path: file, recordCount: 4 });
    expect(r.transitions[0]).toMatchObject({ transitionSequence: 3, status: 'confirmed' });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reports a missing offline file', () => {
    expect(() => inspectProtocolUpgradeTimelineOffline('/nonexistent/headers.json', 1, 2)).toThrow(
      /Cannot read offline input/,
    );
  });

  it('validates release metadata datasets', () => {
    expect(() => parseProtocolReleaseDataset(JSON.stringify({ datasetVersion: 'x', releases: [] }))).toThrow(/"source"/);
    expect(() => parseProtocolReleaseDataset(JSON.stringify({ source: 's', datasetVersion: 'x', releases: [{ protocolVersion: -1 }] }))).toThrow(
      /non-negative integer/,
    );
    expect(() =>
      parseProtocolReleaseDataset(
        JSON.stringify({ source: 's', datasetVersion: 'x', releases: [{ protocolVersion: 21 }, { protocolVersion: 21 }] }),
      ),
    ).toThrow(/more than once/);
  });
});

describe('online inspection (Horizon)', () => {
  // Simulated Horizon ledger universe: ledgers 120–124 are absent; versions
  // change at ledger 151.
  const universe = Array.from({ length: 300 }, (_, i) => i + 1)
    .filter((seq) => seq < 120 || seq > 124)
    .map((seq) => ({ seq, pv: seq <= 150 ? 20 : 21 }));

  let originalFetch: typeof fetch;
  let requestedCursors: string[];

  beforeEach(() => {
    originalFetch = global.fetch;
    requestedCursors = [];
    global.fetch = jest.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const cursor = url.searchParams.get('cursor') ?? '0';
      requestedCursors.push(cursor);
      const pageLimit = Math.min(Number(url.searchParams.get('limit')), 25);
      const after = BigInt(cursor);
      const records = universe
        .filter((u) => (BigInt(u.seq) << 32n) > after)
        .slice(0, pageLimit)
        .map((u) => ({
          sequence: u.seq,
          protocol_version: u.pv,
          paging_token: (BigInt(u.seq) << 32n).toString(),
        }));
      return {
        ok: true,
        status: 200,
        json: async () => ({ _embedded: { records } }),
      } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('paginates ascending from a ledger-ID cursor and matches the offline result', async () => {
    const online = await inspectProtocolUpgradeTimelineOnline('https://horizon.example.test/', 100, 200);
    expect(requestedCursors[0]).toBe((99n << 32n).toString());
    expect(requestedCursors.length).toBeGreaterThan(1);
    expect(online.source).toMatchObject({ type: 'horizon', horizonUrl: 'https://horizon.example.test' });

    const offlineRecords = universe
      .filter((u) => u.seq >= 100 && u.seq <= 200)
      .map((u) => rec(u.seq, u.pv));
    const offline = analyzeProtocolTimeline(offlineRecords, 100, 200);

    expect(online.segments).toEqual(offline.segments);
    expect(online.transitions).toEqual(offline.transitions);
    expect(online.coverage).toEqual(offline.coverage);
    expect(online.warnings).toEqual(offline.warnings);
    expect(online.transitions).toEqual([
      expect.objectContaining({ fromProtocolVersion: 20, toProtocolVersion: 21, status: 'confirmed', transitionSequence: 151 }),
    ]);
    expect(online.coverage.missingRanges).toEqual([{ fromSequence: 120, toSequence: 124, ledgerCount: 5 }]);
  });

  it('rejects an out-of-bounds range before making any request', async () => {
    await expect(inspectProtocolUpgradeTimelineOnline('https://horizon.example.test', 10, 5)).rejects.toThrow(
      /greater than or equal/,
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fails clearly on an HTTP error instead of returning a partial timeline', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 503 }) as unknown as Response) as unknown as typeof fetch;
    await expect(fetchProtocolLedgerRecords('https://horizon.example.test', 1, 10)).rejects.toThrow(
      /HTTP 503.*not built from a partial response/,
    );
  });

  it('fails clearly when Horizon is unreachable', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(fetchProtocolLedgerRecords('https://horizon.example.test', 1, 10)).rejects.toThrow(
      /Failed to reach Horizon ledgers endpoint.*ECONNREFUSED/,
    );
  });
});

describe('protocol-upgrade-timeline CLI', () => {
  it('emits a JSON envelope for offline input', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'protocol-timeline-cli-'));
    const file = path.join(dir, 'headers.json');
    fs.writeFileSync(file, JSON.stringify([...versionRun(1, 3, 20), ...versionRun(4, 6, 21)]));

    const { code, stdout } = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['-r', 'ts-node/register', path.join(process.cwd(), 'src/cli/index.ts'), 'protocol-upgrade-timeline', '1', '6', '--input', file, '--json'],
        { cwd: process.cwd() },
      );
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
      child.on('error', reject);
      child.on('close', (exitCode) => resolve({ code: exitCode, stdout: out }));
    });

    fs.rmSync(dir, { recursive: true, force: true });
    expect(code).toBe(0);
    const envelope = JSON.parse(stdout);
    expect(envelope.ok).toBe(true);
    expect(envelope.data.transitions[0]).toMatchObject({ transitionSequence: 4, status: 'confirmed' });
    expect(envelope.data.coverage.complete).toBe(true);
  }, 60000);
});
