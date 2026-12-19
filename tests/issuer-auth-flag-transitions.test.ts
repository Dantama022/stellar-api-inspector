/**
 * Tests for the ISSUE-332 asset authorization flag transition inspector.
 * Pure logic only — no network calls.
 */

import { Keypair } from '@stellar/stellar-sdk';
import {
  AUTH_FLAG_KEYS,
  buildIssuerAuthFlagReport,
  compareAuthFlagSnapshots,
  evaluateFlagConsistency,
  isValidIssuerId,
  parseAccountSnapshot,
  type AuthFlags,
} from '../src/services/issuer-auth-flag-transitions';
import { formatIssuerAuthFlagTransitionReport } from '../src/output/issuer-auth-flag-transitions-report';

const ISSUER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();

const NONE: AuthFlags = {
  auth_required: false,
  auth_revocable: false,
  auth_immutable: false,
  auth_clawback_enabled: false,
};

function flags(overrides: Partial<AuthFlags> = {}): AuthFlags {
  return { ...NONE, ...overrides };
}

function account(id: string, f: Partial<AuthFlags> | null): unknown {
  return { id, flags: f === null ? undefined : flags(f) };
}

describe('issuer id validation', () => {
  it('accepts G-addresses and rejects other input', () => {
    expect(isValidIssuerId(ISSUER)).toBe(true);
    expect(isValidIssuerId('not-an-account')).toBe(false);
    expect(isValidIssuerId('MBADACCOUNTIDVALUE')).toBe(false);
  });
});

describe('parseAccountSnapshot', () => {
  it('reads a complete Horizon-shaped account response', () => {
    const parsed = parseAccountSnapshot(account(ISSUER, { auth_required: true }));
    expect(parsed.accountId).toBe(ISSUER);
    expect(parsed.flags).toEqual(flags({ auth_required: true }));
    expect(parsed.metadataIssues).toEqual([]);
  });

  it('reports a missing flags object explicitly', () => {
    const parsed = parseAccountSnapshot(account(ISSUER, null));
    expect(parsed.flags).toBeNull();
    expect(parsed.metadataIssues).toContain('flags object is missing.');
  });

  it('reports individual missing and non-boolean flags', () => {
    const parsed = parseAccountSnapshot({
      id: ISSUER,
      flags: { auth_required: 'yes', auth_revocable: false, auth_immutable: false },
    });
    expect(parsed.flags).toBeNull();
    expect(parsed.metadataIssues).toEqual(
      expect.arrayContaining([
        'flags.auth_required is not a boolean.',
        'flags.auth_clawback_enabled is missing.',
      ]),
    );
  });

  it('reports a missing or invalid account ID', () => {
    expect(parseAccountSnapshot({ flags: { ...NONE } }).metadataIssues).toContain('account_id is missing.');
    const bad = parseAccountSnapshot({ id: 'GBAD', flags: { ...NONE } });
    expect(bad.accountId).toBeNull();
    expect(bad.metadataIssues[0]).toContain('not a valid Stellar account ID');
  });

  it('handles non-object responses without throwing', () => {
    for (const raw of [null, 'text', 42, [1, 2]]) {
      const parsed = parseAccountSnapshot(raw);
      expect(parsed.flags).toBeNull();
      expect(parsed.accountId).toBeNull();
      expect(parsed.metadataIssues.length).toBeGreaterThan(0);
    }
  });
});

describe('evaluateFlagConsistency', () => {
  it('flags clawback without revocable as an invalid protocol combination', () => {
    const d = evaluateFlagConsistency(flags({ auth_clawback_enabled: true }), 'current');
    expect(d).toEqual([expect.objectContaining({ code: 'CLAWBACK_REQUIRES_REVOCABLE', severity: 'error' })]);
  });

  it('accepts clawback together with revocable', () => {
    const d = evaluateFlagConsistency(flags({ auth_revocable: true, auth_clawback_enabled: true }), 'current');
    expect(d.filter((x) => x.severity === 'error')).toEqual([]);
  });

  it('warns about revocable without required but does not treat it as invalid', () => {
    const d = evaluateFlagConsistency(flags({ auth_revocable: true }), 'previous');
    expect(d).toEqual([expect.objectContaining({ code: 'REVOCABLE_WITHOUT_REQUIRED', severity: 'warning', scope: 'previous' })]);
  });

  it('reports nothing for open authorization', () => {
    expect(evaluateFlagConsistency(NONE, 'current')).toEqual([]);
  });
});

describe('compareAuthFlagSnapshots', () => {
  it('reports unchanged configurations with no transitions', () => {
    const r = compareAuthFlagSnapshots(flags({ auth_required: true }), flags({ auth_required: true }));
    expect(r.comparison.transitions).toEqual([]);
    expect(r.comparison.unchangedFlags).toEqual([...AUTH_FLAG_KEYS]);
    expect(r.diagnostics).toEqual([]);
  });

  it('identifies added and removed flags with observed and inferred text', () => {
    const r = compareAuthFlagSnapshots(
      flags({ auth_required: true }),
      flags({ auth_required: false, auth_revocable: true }),
    );
    expect(r.comparison.addedFlags).toEqual(['auth_revocable']);
    expect(r.comparison.removedFlags).toEqual(['auth_required']);
    expect(r.comparison.transitions[0].observed).toBe('auth_required changed from true to false');
    expect(r.comparison.transitions[0].inferred).toContain('new trustlines');
    expect(r.comparison.transitions[1].inferred).toContain('revoke');
  });

  it('flags clearing auth_immutable as inconsistent', () => {
    const r = compareAuthFlagSnapshots(flags({ auth_immutable: true }), NONE);
    expect(r.diagnostics.map((d) => d.code)).toContain('IMMUTABLE_CLEARED');
  });

  it('flags authorization flag changes while immutable', () => {
    const r = compareAuthFlagSnapshots(
      flags({ auth_immutable: true, auth_required: true }),
      flags({ auth_immutable: true, auth_required: false }),
    );
    expect(r.diagnostics).toEqual([
      expect.objectContaining({ code: 'FLAG_CHANGED_WHILE_IMMUTABLE', severity: 'error' }),
    ]);
  });

  it('allows setting immutable together with other flag changes in the same transition', () => {
    const r = compareAuthFlagSnapshots(NONE, flags({ auth_immutable: true, auth_required: true }));
    expect(r.diagnostics).toEqual([]);
    expect(r.comparison.addedFlags).toEqual(['auth_required', 'auth_immutable']);
  });
});

describe('buildIssuerAuthFlagReport', () => {
  it('reports current configuration without a comparison when no previous snapshot is given', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, { auth_required: true, auth_revocable: true }),
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(report.status).toBe('ok');
    expect(report.comparison).toBeNull();
    expect(report.current).toEqual({ accountId: ISSUER, flags: flags({ auth_required: true, auth_revocable: true }) });
  });

  it('reports a changed comparison and keeps the issuer identifier', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, { auth_required: true }),
      previous: account(ISSUER, {}),
    });
    expect(report.comparison?.status).toBe('changed');
    expect(report.comparison?.addedFlags).toEqual(['auth_required']);
    expect(report.issuer).toBe(ISSUER);
  });

  it('reports unchanged configurations', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, { auth_required: true, auth_revocable: true }),
      previous: account(ISSUER, { auth_required: true, auth_revocable: true }),
    });
    expect(report.comparison?.status).toBe('unchanged');
    expect(report.status).toBe('ok');
  });

  it('marks comparisons with incomplete snapshots as inconclusive and lists the missing fields', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, {}),
      previous: { id: ISSUER, flags: { auth_required: true } },
    });
    expect(report.comparison?.status).toBe('inconclusive');
    expect(report.status).toBe('inconclusive');
    expect(report.metadataIssues).toContain('Previous snapshot: flags.auth_revocable is missing.');
  });

  it('fails the comparison when snapshots are for different accounts', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, {}),
      previous: account(OTHER, {}),
    });
    expect(report.comparison?.status).toBe('failed');
    expect(report.diagnostics.map((d) => d.code)).toContain('SNAPSHOT_ACCOUNT_MISMATCH');
    expect(report.status).toBe('error');
  });

  it('reports a current account that belongs to a different issuer', () => {
    const report = buildIssuerAuthFlagReport({ issuer: ISSUER, source: 'file', current: account(OTHER, {}) });
    expect(report.diagnostics.map((d) => d.code)).toContain('ISSUER_MISMATCH');
  });

  it('reports malformed current responses explicitly instead of guessing flags', () => {
    const report = buildIssuerAuthFlagReport({ issuer: ISSUER, source: 'file', current: { id: ISSUER } });
    expect(report.current.flags).toBeNull();
    expect(report.status).toBe('error');
    expect(report.diagnostics.map((d) => d.code)).toContain('ACCOUNT_FLAGS_UNAVAILABLE');
    expect(report.metadataIssues).toContain('flags object is missing.');
  });

  it('reports live load failures as missing account metadata', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'horizon',
      current: null,
      currentError: 'Not Found',
    });
    expect(report.metadataIssues[0]).toBe('Current account could not be loaded: Not Found');
    expect(report.current.flags).toBeNull();
  });

  it('reports invalid clawback combinations from the current snapshot as errors', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, { auth_clawback_enabled: true }),
    });
    expect(report.status).toBe('error');
    expect(report.diagnostics.map((d) => d.code)).toContain('CLAWBACK_REQUIRES_REVOCABLE');
  });
});

describe('formatIssuerAuthFlagTransitionReport', () => {
  it('renders observed flags, transitions and diagnostics', () => {
    const report = buildIssuerAuthFlagReport({
      issuer: ISSUER,
      source: 'file',
      current: account(ISSUER, { auth_immutable: true }),
      previous: account(ISSUER, {}),
    });
    const text = formatIssuerAuthFlagTransitionReport(report);
    expect(text).toContain(ISSUER);
    expect(text).toContain('auth_immutable');
    expect(text).toContain('Inferred consequence');
    expect(text).toContain('Snapshot Comparison');
  });

  it('renders missing metadata explicitly', () => {
    const report = buildIssuerAuthFlagReport({ issuer: ISSUER, source: 'file', current: { id: ISSUER } });
    const text = formatIssuerAuthFlagTransitionReport(report);
    expect(text).toContain('Missing or Malformed Account Metadata');
    expect(text).toContain('flags object is missing.');
  });
});
