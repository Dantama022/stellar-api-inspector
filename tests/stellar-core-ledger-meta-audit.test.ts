/**
 * Tests for ISSUE-301: Stellar Core Ledger Close Metadata Consistency and Hash Reference Audit
 */

import {
  runLedgerMetaAudit,
  type LedgerHeaderRecord,
  type LedgerCloseMetaRecord,
} from '../src/services/stellar-core-ledger-meta-audit';

const HASH_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HASH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HASH_C = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

function makeHeaders(overrides: Partial<LedgerHeaderRecord>[] = []): LedgerHeaderRecord[] {
  return overrides.map((o, i) => ({
    ledgerSeq: 100 + i,
    ledgerHash: o.ledgerHash ?? [HASH_A, HASH_B, HASH_C][i % 3],
    previousLedgerHash: i === 0 ? undefined : overrides[i - 1].ledgerHash ?? [HASH_A, HASH_B, HASH_C][(i - 1) % 3],
    txSetCount: 10,
    ...o,
  }));
}

describe('runLedgerMetaAudit (ISSUE-301)', () => {
  it('skips all checks when no data is supplied', () => {
    const report = runLedgerMetaAudit({});
    expect(report.summary.checksSkipped).toBeGreaterThan(0);
    expect(report.summary.checksFailed).toBe(0);
    expect(report.findings.some((f) => f.category === 'no-data')).toBe(true);
  });

  it('includes scope disclaimer', () => {
    const report = runLedgerMetaAudit({});
    expect(report.scope.description).toMatch(/never connects/i);
    expect(report.scope.description).toMatch(/skipped/i);
  });

  it('passes continuity check for consecutive sequences', () => {
    const headers = makeHeaders([{}, {}, {}]);
    const report = runLedgerMetaAudit({ headers });
    const check = report.checks.find((c) => c.id === 'header-sequence-continuity');
    expect(check?.status).toBe('pass');
  });

  it('fails continuity check when there is a sequence gap', () => {
    const headers: LedgerHeaderRecord[] = [
      { ledgerSeq: 100, ledgerHash: HASH_A },
      { ledgerSeq: 102, ledgerHash: HASH_B, previousLedgerHash: HASH_A },
    ];
    const report = runLedgerMetaAudit({ headers });
    const check = report.checks.find((c) => c.id === 'header-sequence-continuity');
    expect(check?.status).toBe('fail');
    expect(report.findings.some((f) => f.category === 'sequence-gap')).toBe(true);
  });

  it('passes hash chain check for valid chain', () => {
    const headers: LedgerHeaderRecord[] = [
      { ledgerSeq: 100, ledgerHash: HASH_A },
      { ledgerSeq: 101, ledgerHash: HASH_B, previousLedgerHash: HASH_A },
      { ledgerSeq: 102, ledgerHash: HASH_C, previousLedgerHash: HASH_B },
    ];
    const report = runLedgerMetaAudit({ headers });
    const check = report.checks.find((c) => c.id === 'previous-ledger-hash-chain');
    expect(check?.status).toBe('pass');
    expect(report.findings.some((f) => f.category === 'previous-hash-mismatch')).toBe(false);
  });

  it('fails hash chain check when previous hash is wrong', () => {
    const headers: LedgerHeaderRecord[] = [
      { ledgerSeq: 100, ledgerHash: HASH_A },
      { ledgerSeq: 101, ledgerHash: HASH_B, previousLedgerHash: HASH_C }, // wrong
    ];
    const report = runLedgerMetaAudit({ headers });
    const check = report.checks.find((c) => c.id === 'previous-ledger-hash-chain');
    expect(check?.status).toBe('fail');
    expect(report.findings.some((f) => f.category === 'previous-hash-mismatch')).toBe(true);
  });

  it('is case-insensitive for hash comparison', () => {
    const headers: LedgerHeaderRecord[] = [
      { ledgerSeq: 100, ledgerHash: HASH_A.toUpperCase() },
      { ledgerSeq: 101, ledgerHash: HASH_B, previousLedgerHash: HASH_A.toLowerCase() },
    ];
    const report = runLedgerMetaAudit({ headers });
    const check = report.checks.find((c) => c.id === 'previous-ledger-hash-chain');
    expect(check?.status).toBe('pass');
  });

  it('passes header-meta hash agreement when hashes match', () => {
    const headers: LedgerHeaderRecord[] = [{ ledgerSeq: 100, ledgerHash: HASH_A }];
    const closeMeta: LedgerCloseMetaRecord[] = [{ ledgerSeq: 100, ledgerHash: HASH_A }];
    const report = runLedgerMetaAudit({ headers, closeMeta });
    const check = report.checks.find((c) => c.id === 'header-meta-hash-agreement');
    expect(check?.status).toBe('pass');
  });

  it('fails header-meta hash agreement when hashes differ', () => {
    const headers: LedgerHeaderRecord[] = [{ ledgerSeq: 100, ledgerHash: HASH_A }];
    const closeMeta: LedgerCloseMetaRecord[] = [{ ledgerSeq: 100, ledgerHash: HASH_B }];
    const report = runLedgerMetaAudit({ headers, closeMeta });
    const check = report.checks.find((c) => c.id === 'header-meta-hash-agreement');
    expect(check?.status).toBe('fail');
    expect(report.findings.some((f) => f.category === 'hash-mismatch')).toBe(true);
  });

  it('skips tx-count check when counts are absent', () => {
    const headers: LedgerHeaderRecord[] = [{ ledgerSeq: 100 }];
    const closeMeta: LedgerCloseMetaRecord[] = [{ ledgerSeq: 100 }];
    const report = runLedgerMetaAudit({ headers, closeMeta });
    const check = report.checks.find((c) => c.id === 'tx-count-consistency');
    expect(check?.status).toBe('skipped');
  });

  it('passes tx-count check when counts match', () => {
    const headers: LedgerHeaderRecord[] = [{ ledgerSeq: 100, txSetCount: 5 }];
    const closeMeta: LedgerCloseMetaRecord[] = [{ ledgerSeq: 100, txResultCount: 5 }];
    const report = runLedgerMetaAudit({ headers, closeMeta });
    const check = report.checks.find((c) => c.id === 'tx-count-consistency');
    expect(check?.status).toBe('pass');
  });

  it('fails tx-count check when counts differ', () => {
    const headers: LedgerHeaderRecord[] = [{ ledgerSeq: 100, txSetCount: 5 }];
    const closeMeta: LedgerCloseMetaRecord[] = [{ ledgerSeq: 100, txResultCount: 3 }];
    const report = runLedgerMetaAudit({ headers, closeMeta });
    const check = report.checks.find((c) => c.id === 'tx-count-consistency');
    expect(check?.status).toBe('fail');
    expect(report.findings.some((f) => f.category === 'tx-count-mismatch')).toBe(true);
  });

  it('reports orphaned close-meta as info finding', () => {
    const headers: LedgerHeaderRecord[] = [{ ledgerSeq: 100 }];
    const closeMeta: LedgerCloseMetaRecord[] = [
      { ledgerSeq: 100 },
      { ledgerSeq: 999 }, // orphan
    ];
    const report = runLedgerMetaAudit({ headers, closeMeta });
    const check = report.checks.find((c) => c.id === 'close-meta-header-coverage');
    expect(check?.status).toBe('fail');
    expect(report.findings.some((f) => f.category === 'ledger-meta-orphan' && f.ledgerSeq === 999)).toBe(true);
  });

  it('reports duplicate header records', () => {
    const headers: LedgerHeaderRecord[] = [
      { ledgerSeq: 100, ledgerHash: HASH_A },
      { ledgerSeq: 100, ledgerHash: HASH_B },
    ];
    const report = runLedgerMetaAudit({ headers });
    expect(report.findings.some((f) => f.category === 'duplicate-sequence')).toBe(true);
  });

  it('skips hash chain check when only one header is supplied', () => {
    const report = runLedgerMetaAudit({ headers: [{ ledgerSeq: 100 }] });
    const check = report.checks.find((c) => c.id === 'previous-ledger-hash-chain');
    expect(check?.status).toBe('skipped');
  });

  it('summary counts are consistent with checks', () => {
    const headers: LedgerHeaderRecord[] = [
      { ledgerSeq: 100, ledgerHash: HASH_A },
      { ledgerSeq: 101, ledgerHash: HASH_B, previousLedgerHash: HASH_A },
    ];
    const report = runLedgerMetaAudit({ headers });
    expect(report.summary.checksPassed + report.summary.checksFailed + report.summary.checksSkipped)
      .toBe(report.summary.checksTotal);
  });

  it('records counts correctly', () => {
    const report = runLedgerMetaAudit({ headers: makeHeaders([{}, {}, {}]) });
    expect(report.headersSupplied).toBe(3);
    expect(report.closeMetaSupplied).toBe(0);
  });
});
