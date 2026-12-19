/**
 * Tests for the ISSUE-331 account sequence ledger reference inspector.
 * Pure logic only — no network calls.
 */

import { Keypair } from '@stellar/stellar-sdk';
import {
  buildSequenceSnapshotReport,
  compareSequenceSnapshots,
  isValidAccountId,
  parseSequenceSnapshot,
} from '../src/services/account-sequence-snapshot';
import { formatSequenceSnapshotReport } from '../src/output/account-sequence-snapshot-report';

const ACCOUNT = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();

function response(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    sequence: '1000',
    sequence_ledger: 5000,
    sequence_time: '1700000000',
    ...overrides,
  };
}

describe('account id validation', () => {
  it('accepts G-addresses and rejects other input', () => {
    expect(isValidAccountId(ACCOUNT)).toBe(true);
    expect(isValidAccountId('not-an-account')).toBe(false);
  });
});

describe('parseSequenceSnapshot', () => {
  it('reads sequence and ledger reference from a valid Horizon-shaped response', () => {
    const parsed = parseSequenceSnapshot(response(ACCOUNT));
    expect(parsed.accountId).toBe(ACCOUNT);
    expect(parsed.sequence).toBe('1000');
    expect(parsed.sequenceLedger).toBe(5000);
    expect(parsed.sequenceTime).toBe(new Date(1700000000 * 1000).toISOString());
    expect(parsed.metadataIssues).toEqual([]);
  });

  it('reports missing ledger metadata without inventing values', () => {
    const raw = response(ACCOUNT);
    delete raw.sequence_ledger;
    delete raw.sequence_time;
    const parsed = parseSequenceSnapshot(raw);
    expect(parsed.sequence).toBe('1000');
    expect(parsed.sequenceLedger).toBeNull();
    expect(parsed.sequenceTime).toBeNull();
    expect(parsed.metadataIssues).toEqual(
      expect.arrayContaining([
        'sequence_ledger is missing; the ledger reference is unavailable.',
        'sequence_time is missing.',
      ]),
    );
  });

  it('rejects malformed sequence values explicitly', () => {
    for (const bad of ['abc', '-1', '1.5', '', 1000, '9223372036854775808']) {
      const parsed = parseSequenceSnapshot(response(ACCOUNT, { sequence: bad }));
      expect(parsed.sequence).toBeNull();
      expect(parsed.metadataIssues.some((m) => m.startsWith('sequence is malformed'))).toBe(true);
    }
  });

  it('rejects malformed sequence_ledger and sequence_time values', () => {
    const ledger = parseSequenceSnapshot(response(ACCOUNT, { sequence_ledger: 0 }));
    expect(ledger.sequenceLedger).toBeNull();
    expect(ledger.metadataIssues[0]).toContain('sequence_ledger is malformed');

    const stringLedger = parseSequenceSnapshot(response(ACCOUNT, { sequence_ledger: '5000' }));
    expect(stringLedger.sequenceLedger).toBeNull();

    const time = parseSequenceSnapshot(response(ACCOUNT, { sequence_time: 'yesterday' }));
    expect(time.sequenceTime).toBeNull();
    expect(time.metadataIssues).toContain('sequence_time is malformed: "yesterday"');
  });

  it('reports a missing or invalid account ID', () => {
    const missing = parseSequenceSnapshot({ sequence: '1' });
    expect(missing.metadataIssues).toContain('account_id is missing.');
    const bad = parseSequenceSnapshot({ id: 'GBAD', sequence: '1' });
    expect(bad.accountId).toBeNull();
    expect(bad.metadataIssues[0]).toContain('not a valid Stellar account ID');
  });

  it('handles non-object responses without throwing', () => {
    for (const raw of [null, 'text', 42, [1, 2]]) {
      const parsed = parseSequenceSnapshot(raw);
      expect(parsed.sequence).toBeNull();
      expect(parsed.metadataIssues.length).toBeGreaterThan(0);
    }
  });
});

describe('compareSequenceSnapshots', () => {
  const base = parseSequenceSnapshot(response(ACCOUNT));

  it('reports unchanged sequences with a checked ledger reference', () => {
    const result = compareSequenceSnapshots(base, parseSequenceSnapshot(response(ACCOUNT)));
    expect(result.status).toBe('unchanged');
    expect(result.observedDifference).toBe('0');
    expect(result.ledgerReferenceCheck).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports an increased sequence as an observed difference, not a transaction count', () => {
    const current = parseSequenceSnapshot(response(ACCOUNT, { sequence: '1003', sequence_ledger: 5010 }));
    const result = compareSequenceSnapshots(base, current);
    expect(result.status).toBe('increased');
    expect(result.observedDifference).toBe('3');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a decreased sequence as an error because it violates protocol history', () => {
    const current = parseSequenceSnapshot(response(ACCOUNT, { sequence: '900', sequence_ledger: 4000 }));
    const result = compareSequenceSnapshots(base, current);
    expect(result.status).toBe('decreased');
    expect(result.observedDifference).toBe('-100');
    expect(result.diagnostics.map((d) => d.code)).toContain('SEQUENCE_DECREASED');
    expect(result.diagnostics.find((d) => d.code === 'SEQUENCE_DECREASED')?.severity).toBe('error');
  });

  it('flags a sequence_ledger that moves backwards', () => {
    const current = parseSequenceSnapshot(response(ACCOUNT, { sequence: '1001', sequence_ledger: 4000 }));
    const result = compareSequenceSnapshots(base, current);
    expect(result.diagnostics.map((d) => d.code)).toContain('LEDGER_REFERENCE_REGRESSED');
  });

  it('warns when the ledger reference moves without a sequence change', () => {
    const current = parseSequenceSnapshot(response(ACCOUNT, { sequence_ledger: 5100 }));
    const result = compareSequenceSnapshots(base, current);
    expect(result.status).toBe('unchanged');
    expect(result.diagnostics.map((d) => d.code)).toContain('LEDGER_REFERENCE_CHANGED_WITHOUT_SEQUENCE_CHANGE');
  });

  it('warns when the sequence changes but the ledger reference does not advance', () => {
    const current = parseSequenceSnapshot(response(ACCOUNT, { sequence: '1002' }));
    const result = compareSequenceSnapshots(base, current);
    expect(result.status).toBe('increased');
    expect(result.diagnostics.map((d) => d.code)).toContain('LEDGER_REFERENCE_NOT_ADVANCED');
  });

  it('marks the ledger check unavailable when a snapshot lacks sequence_ledger', () => {
    const current = parseSequenceSnapshot(response(ACCOUNT, { sequence: '1001', sequence_ledger: undefined }));
    const result = compareSequenceSnapshots(base, current);
    expect(result.status).toBe('increased');
    expect(result.ledgerReferenceCheck).toBe('unavailable');
  });
});

describe('buildSequenceSnapshotReport', () => {
  const generatedAt = '2026-01-01T00:00:00.000Z';

  it('reports the current snapshot without a comparison when no previous snapshot is given', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: response(ACCOUNT),
      generatedAt,
    });
    expect(report.status).toBe('ok');
    expect(report.previous).toBeNull();
    expect(report.comparison).toBeNull();
    expect(report.current.sequence).toBe('1000');
    expect(report.current.ledgerReference).toEqual({
      available: true,
      sequenceLedger: 5000,
      sequenceTime: new Date(1700000000 * 1000).toISOString(),
    });
  });

  it('keeps both snapshots and the comparison in the report', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'horizon',
      horizonUrl: 'https://example.test',
      current: response(ACCOUNT, { sequence: '1004', sequence_ledger: 5200 }),
      previous: response(ACCOUNT),
      generatedAt,
    });
    expect(report.current.source).toBe('horizon');
    expect(report.previous?.source).toBe('file');
    expect(report.previous?.sequence).toBe('1000');
    expect(report.comparison?.status).toBe('increased');
    expect(report.comparison?.observedDifference).toBe('4');
    expect(report.status).toBe('ok');
  });

  it('warns when the ledger reference is unavailable, while keeping the confirmed sequence', () => {
    const raw = response(ACCOUNT);
    delete raw.sequence_ledger;
    const report = buildSequenceSnapshotReport({ accountId: ACCOUNT, source: 'file', current: raw, generatedAt });
    expect(report.status).toBe('warning');
    expect(report.current.sequence).toBe('1000');
    expect(report.current.ledgerReference.available).toBe(false);
    expect(report.diagnostics.map((d) => d.code)).toContain('LEDGER_REFERENCE_UNAVAILABLE');
  });

  it('reports a missing current sequence as an error and does not guess a value', () => {
    const raw = response(ACCOUNT);
    delete raw.sequence;
    const report = buildSequenceSnapshotReport({ accountId: ACCOUNT, source: 'file', current: raw, generatedAt });
    expect(report.status).toBe('error');
    expect(report.current.sequence).toBeNull();
    expect(report.diagnostics.map((d) => d.code)).toContain('SEQUENCE_UNAVAILABLE');
  });

  it('reports live load failures as missing account metadata', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'horizon',
      current: null,
      currentError: 'Not Found',
      generatedAt,
    });
    expect(report.status).toBe('error');
    expect(report.metadataIssues[0]).toBe('Current account could not be loaded: Not Found');
  });

  it('reports a current response for a different account', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: response(OTHER),
      generatedAt,
    });
    expect(report.diagnostics.map((d) => d.code)).toContain('ACCOUNT_ID_MISMATCH');
    expect(report.status).toBe('error');
  });

  it('rejects comparisons between snapshots of different accounts', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: response(ACCOUNT),
      previous: response(OTHER),
      generatedAt,
    });
    expect(report.comparison?.status).toBe('failed');
    expect(report.comparison?.observedDifference).toBeNull();
    expect(report.diagnostics.map((d) => d.code)).toContain('SNAPSHOT_ACCOUNT_MISMATCH');
  });

  it('marks comparisons with a malformed previous sequence as inconclusive', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: response(ACCOUNT),
      previous: response(ACCOUNT, { sequence: 'bad' }),
      generatedAt,
    });
    expect(report.comparison?.status).toBe('inconclusive');
    expect(report.comparison?.observedDifference).toBeNull();
    expect(report.previous?.sequence).toBeNull();
    expect(report.metadataIssues).toEqual(
      expect.arrayContaining([expect.stringContaining('Previous snapshot: sequence is malformed')]),
    );
    expect(report.status).toBe('inconclusive');
  });

  it('gives offline and live inputs the same snapshot values for equivalent responses', () => {
    const raw = response(ACCOUNT, { sequence: '77', sequence_ledger: 42 });
    const offline = buildSequenceSnapshotReport({ accountId: ACCOUNT, source: 'file', current: raw, generatedAt });
    const online = buildSequenceSnapshotReport({ accountId: ACCOUNT, source: 'horizon', current: raw, generatedAt });
    expect(online.current).toEqual({ ...offline.current, source: 'horizon' });
    expect(online.status).toBe(offline.status);
  });

  it('does not expose transaction count or consumption fields', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: response(ACCOUNT, { sequence: '1005', sequence_ledger: 5300 }),
      previous: response(ACCOUNT),
      generatedAt,
    });
    const keys = Object.keys(report.comparison ?? {});
    expect(keys.some((k) => /transaction|consum/i.test(k))).toBe(false);
  });
});

describe('formatSequenceSnapshotReport', () => {
  it('renders sequence, ledger context and unavailable references explicitly', () => {
    const raw = response(ACCOUNT);
    delete raw.sequence_ledger;
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: raw,
      previous: response(ACCOUNT, { sequence: '999' }),
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    const text = formatSequenceSnapshotReport(report);
    expect(text).toContain(ACCOUNT);
    expect(text).toContain('1000');
    expect(text).toContain('unavailable (not in response)');
    expect(text).toContain('not a transaction count');
    expect(text).toContain('LEDGER_REFERENCE_UNAVAILABLE');
  });

  it('keeps human-readable and JSON output consistent for the same report', () => {
    const report = buildSequenceSnapshotReport({
      accountId: ACCOUNT,
      source: 'file',
      current: response(ACCOUNT, { sequence: '1002', sequence_ledger: 5100 }),
      previous: response(ACCOUNT),
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    const parsed = JSON.parse(JSON.stringify({ ok: true, data: report })) as {
      ok: boolean;
      data: typeof report;
    };
    const text = formatSequenceSnapshotReport(report);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.comparison?.status).toBe('increased');
    expect(text).toContain(parsed.data.comparison?.observedDifference ?? '');
    expect(text).toContain(String(parsed.data.current.ledgerReference.sequenceLedger));
    expect(text).toContain('increased');
  });
});
