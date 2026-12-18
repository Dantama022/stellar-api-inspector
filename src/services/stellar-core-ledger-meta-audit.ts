/**
 * Stellar Core Ledger Close Metadata Consistency and Hash Reference Audit
 *
 * ISSUE-301: Add Stellar Core Ledger Close Metadata Consistency and Hash Reference Audit
 *
 * Validates consistency of ledger close metadata across consecutive Stellar Core
 * ledger records.  Operates on caller-supplied ledger header and close-metadata
 * objects; it never connects to a live node, never modifies data, and never
 * treats the absence of optional metadata as an integrity failure.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live node connections are opened.
 * - No data is modified.
 * - Unavailable optional metadata produces "skipped" check entries, not failures.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A minimal ledger header as parsed from XDR or a JSON export.
 * All fields are optional because callers may supply partial data.
 */
export interface LedgerHeaderRecord {
  /** Ledger sequence number. */
  ledgerSeq: number;
  /** Hash of this ledger header (hex string). */
  ledgerHash?: string;
  /** Hash of the previous ledger header (hex string). */
  previousLedgerHash?: string;
  /** Number of transactions in this ledger, if available. */
  txSetCount?: number;
  /** Close time (Unix epoch seconds), if available. */
  closeTime?: number;
  /** Protocol version, if available. */
  ledgerVersion?: number;
}

/**
 * A minimal ledger close metadata record.
 * All fields are optional.
 */
export interface LedgerCloseMetaRecord {
  /** Ledger sequence this metadata covers. */
  ledgerSeq: number;
  /** Hash of the ledger header this metadata corresponds to (hex string). */
  ledgerHash?: string;
  /** Number of transaction results included in this metadata. */
  txResultCount?: number;
  /** Whether the metadata indicates a protocol upgrade occurred. */
  protocolUpgrade?: boolean;
}

export interface LedgerMetaAuditOptions {
  /**
   * Ledger header records, ordered ascending by ledgerSeq.
   * May be provided as an array of parsed objects or omitted.
   */
  headers?: LedgerHeaderRecord[];
  /**
   * Ledger close metadata records.
   * May be provided as an array of parsed objects or omitted.
   */
  closeMeta?: LedgerCloseMetaRecord[];
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type CheckStatus = 'pass' | 'fail' | 'skipped';
export type FindingSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface LedgerMetaCheck {
  id: string;
  description: string;
  status: CheckStatus;
  /** Ledger sequence relevant to this check, if applicable. */
  ledgerSeq?: number;
  /** Additional detail when status is 'fail' or 'skipped'. */
  detail?: string;
}

export interface LedgerMetaFinding {
  id: string;
  severity: FindingSeverity;
  category:
    | 'sequence-gap'
    | 'hash-mismatch'
    | 'previous-hash-mismatch'
    | 'tx-count-mismatch'
    | 'ledger-meta-orphan'
    | 'duplicate-sequence'
    | 'no-data'
    | 'note';
  ledgerSeq?: number;
  title: string;
  description: string;
}

export interface LedgerMetaAuditReport {
  generatedAt: string;
  headersSupplied: number;
  closeMetaSupplied: number;
  checks: LedgerMetaCheck[];
  findings: LedgerMetaFinding[];
  summary: {
    checksTotal: number;
    checksPassed: number;
    checksFailed: number;
    checksSkipped: number;
    criticalCount: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
  };
  scope: {
    description: string;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function normalizeHash(h: string | undefined): string | undefined {
  return h?.toLowerCase().replace(/^0x/, '');
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runLedgerMetaAudit(
  options: LedgerMetaAuditOptions,
): LedgerMetaAuditReport {
  const findings: LedgerMetaFinding[] = [];
  const checks: LedgerMetaCheck[] = [];

  const headers = options.headers ?? [];
  const closeMeta = options.closeMeta ?? [];

  // Build lookup maps
  const headerBySeq = new Map<number, LedgerHeaderRecord>();
  const closeMetaBySeq = new Map<number, LedgerCloseMetaRecord>();

  for (const h of headers) {
    if (headerBySeq.has(h.ledgerSeq)) {
      findings.push({
        id: `duplicate-header-seq-${h.ledgerSeq}`,
        severity: 'error',
        category: 'duplicate-sequence',
        ledgerSeq: h.ledgerSeq,
        title: `Duplicate header record at sequence ${h.ledgerSeq}`,
        description: `More than one ledger header record was supplied for sequence ${h.ledgerSeq}. Only the first occurrence is used for validation.`,
      });
    } else {
      headerBySeq.set(h.ledgerSeq, h);
    }
  }

  for (const m of closeMeta) {
    if (closeMetaBySeq.has(m.ledgerSeq)) {
      findings.push({
        id: `duplicate-meta-seq-${m.ledgerSeq}`,
        severity: 'error',
        category: 'duplicate-sequence',
        ledgerSeq: m.ledgerSeq,
        title: `Duplicate close-meta record at sequence ${m.ledgerSeq}`,
        description: `More than one ledger close-meta record was supplied for sequence ${m.ledgerSeq}. Only the first occurrence is used.`,
      });
    } else {
      closeMetaBySeq.set(m.ledgerSeq, m);
    }
  }

  // -------------------------------------------------------------------------
  // Check 1: No data supplied
  // -------------------------------------------------------------------------
  if (headers.length === 0 && closeMeta.length === 0) {
    findings.push({
      id: 'no-data',
      severity: 'info',
      category: 'no-data',
      title: 'No ledger data supplied',
      description:
        'No ledger header or close-metadata records were provided. Supply records via the headers or closeMeta options to enable consistency validation.',
    });
    checks.push({
      id: 'data-availability',
      description: 'Ledger data is available for inspection',
      status: 'skipped',
      detail: 'No data was supplied.',
    });
    return buildReport(headers.length, closeMeta.length, checks, findings);
  }

  // -------------------------------------------------------------------------
  // Check 2: Header sequence continuity
  // -------------------------------------------------------------------------
  if (headers.length >= 2) {
    const sortedHeaders = [...headers].sort((a, b) => a.ledgerSeq - b.ledgerSeq);
    let gapFound = false;
    for (let i = 1; i < sortedHeaders.length; i++) {
      const prev = sortedHeaders[i - 1];
      const curr = sortedHeaders[i];
      const expected = prev.ledgerSeq + 1;
      if (curr.ledgerSeq !== expected) {
        gapFound = true;
        findings.push({
          id: `sequence-gap-${prev.ledgerSeq}-${curr.ledgerSeq}`,
          severity: 'warning',
          category: 'sequence-gap',
          ledgerSeq: curr.ledgerSeq,
          title: `Sequence gap between ledger ${prev.ledgerSeq} and ${curr.ledgerSeq}`,
          description: `Expected consecutive sequence ${expected} but found ${curr.ledgerSeq}. The supplied dataset may be incomplete for this range.`,
        });
      }
    }
    checks.push({
      id: 'header-sequence-continuity',
      description: 'Header ledger sequences are consecutive',
      status: gapFound ? 'fail' : 'pass',
      detail: gapFound ? 'One or more sequence gaps detected.' : undefined,
    });
  } else {
    checks.push({
      id: 'header-sequence-continuity',
      description: 'Header ledger sequences are consecutive',
      status: 'skipped',
      detail: 'Fewer than two header records supplied.',
    });
  }

  // -------------------------------------------------------------------------
  // Check 3: Previous-ledger hash chain
  // -------------------------------------------------------------------------
  if (headers.length >= 2) {
    const sortedHeaders = [...headers].sort((a, b) => a.ledgerSeq - b.ledgerSeq);
    let hashChainBroken = false;
    for (let i = 1; i < sortedHeaders.length; i++) {
      const prev = sortedHeaders[i - 1];
      const curr = sortedHeaders[i];
      // Only validate when both sides of the link have hashes
      if (prev.ledgerHash === undefined || curr.previousLedgerHash === undefined) {
        continue;
      }
      const prevHash = normalizeHash(prev.ledgerHash);
      const currPrev = normalizeHash(curr.previousLedgerHash);
      if (prevHash !== currPrev) {
        hashChainBroken = true;
        findings.push({
          id: `prev-hash-mismatch-${curr.ledgerSeq}`,
          severity: 'error',
          category: 'previous-hash-mismatch',
          ledgerSeq: curr.ledgerSeq,
          title: `Previous-ledger hash mismatch at sequence ${curr.ledgerSeq}`,
          description: `Ledger ${curr.ledgerSeq} references previous hash "${curr.previousLedgerHash}" but ledger ${prev.ledgerSeq} has hash "${prev.ledgerHash}". This indicates an inconsistency in the hash chain.`,
        });
      }
    }
    const hashesAvailable = sortedHeaders.some(
      (h, i) => i > 0 && h.previousLedgerHash !== undefined && sortedHeaders[i - 1].ledgerHash !== undefined,
    );
    checks.push({
      id: 'previous-ledger-hash-chain',
      description: 'Each header correctly references the previous header hash',
      status: hashesAvailable ? (hashChainBroken ? 'fail' : 'pass') : 'skipped',
      detail: !hashesAvailable
        ? 'Insufficient hash data to validate chain.'
        : hashChainBroken
        ? 'One or more previous-hash references do not match.'
        : undefined,
    });
  } else {
    checks.push({
      id: 'previous-ledger-hash-chain',
      description: 'Each header correctly references the previous header hash',
      status: 'skipped',
      detail: 'Fewer than two header records supplied.',
    });
  }

  // -------------------------------------------------------------------------
  // Check 4: Header ↔ close-meta ledger hash agreement
  // -------------------------------------------------------------------------
  const sharedSeqs = [...headerBySeq.keys()].filter((s) => closeMetaBySeq.has(s));
  if (sharedSeqs.length > 0) {
    let mismatchFound = false;
    for (const seq of sharedSeqs) {
      const h = headerBySeq.get(seq)!;
      const m = closeMetaBySeq.get(seq)!;
      if (h.ledgerHash === undefined || m.ledgerHash === undefined) continue;
      if (normalizeHash(h.ledgerHash) !== normalizeHash(m.ledgerHash)) {
        mismatchFound = true;
        findings.push({
          id: `hash-mismatch-${seq}`,
          severity: 'error',
          category: 'hash-mismatch',
          ledgerSeq: seq,
          title: `Ledger hash mismatch at sequence ${seq}`,
          description: `Header reports hash "${h.ledgerHash}" but the close-meta record reports "${m.ledgerHash}" for the same sequence. These values must agree.`,
        });
      }
    }
    checks.push({
      id: 'header-meta-hash-agreement',
      description: 'Header and close-meta hashes agree for the same ledger sequence',
      status: mismatchFound ? 'fail' : 'pass',
      detail: mismatchFound ? 'Hash disagreements detected.' : undefined,
    });
  } else if (headers.length > 0 && closeMeta.length > 0) {
    checks.push({
      id: 'header-meta-hash-agreement',
      description: 'Header and close-meta hashes agree for the same ledger sequence',
      status: 'skipped',
      detail: 'No ledger sequences are present in both the header and close-meta inputs.',
    });
  } else {
    checks.push({
      id: 'header-meta-hash-agreement',
      description: 'Header and close-meta hashes agree for the same ledger sequence',
      status: 'skipped',
      detail: 'Only one of headers or closeMeta was supplied.',
    });
  }

  // -------------------------------------------------------------------------
  // Check 5: Transaction count consistency (header txSetCount vs meta txResultCount)
  // -------------------------------------------------------------------------
  if (sharedSeqs.length > 0) {
    let txMismatchFound = false;
    let txDataAvailable = false;
    for (const seq of sharedSeqs) {
      const h = headerBySeq.get(seq)!;
      const m = closeMetaBySeq.get(seq)!;
      if (h.txSetCount === undefined || m.txResultCount === undefined) continue;
      txDataAvailable = true;
      if (h.txSetCount !== m.txResultCount) {
        txMismatchFound = true;
        findings.push({
          id: `tx-count-mismatch-${seq}`,
          severity: 'warning',
          category: 'tx-count-mismatch',
          ledgerSeq: seq,
          title: `Transaction count mismatch at sequence ${seq}`,
          description: `Header indicates ${h.txSetCount} transaction(s) in the transaction set, but the close-meta record contains ${m.txResultCount} transaction result(s). This discrepancy warrants investigation.`,
        });
      }
    }
    checks.push({
      id: 'tx-count-consistency',
      description: 'Header transaction set count matches close-meta result count',
      status: !txDataAvailable ? 'skipped' : txMismatchFound ? 'fail' : 'pass',
      detail: !txDataAvailable ? 'Transaction count data not available in supplied records.' : undefined,
    });
  } else {
    checks.push({
      id: 'tx-count-consistency',
      description: 'Header transaction set count matches close-meta result count',
      status: 'skipped',
      detail: 'No sequences are present in both headers and close-meta.',
    });
  }

  // -------------------------------------------------------------------------
  // Check 6: Orphaned close-meta (no matching header)
  // -------------------------------------------------------------------------
  if (headers.length > 0 && closeMeta.length > 0) {
    const orphans = [...closeMetaBySeq.keys()].filter((s) => !headerBySeq.has(s));
    if (orphans.length > 0) {
      for (const seq of orphans) {
        findings.push({
          id: `orphan-close-meta-${seq}`,
          severity: 'info',
          category: 'ledger-meta-orphan',
          ledgerSeq: seq,
          title: `Close-meta record at sequence ${seq} has no matching header`,
          description: `A close-meta record was supplied for sequence ${seq}, but no corresponding header was found. This may mean the header was not included in the supplied dataset.`,
        });
      }
    }
    checks.push({
      id: 'close-meta-header-coverage',
      description: 'All close-meta records have a corresponding header',
      status: orphans.length > 0 ? 'fail' : 'pass',
      detail: orphans.length > 0 ? `${orphans.length} orphan(s) found.` : undefined,
    });
  } else {
    checks.push({
      id: 'close-meta-header-coverage',
      description: 'All close-meta records have a corresponding header',
      status: 'skipped',
      detail: 'Only one of headers or closeMeta was supplied.',
    });
  }

  return buildReport(headers.length, closeMeta.length, checks, findings);
}

function buildReport(
  headersSupplied: number,
  closeMetaSupplied: number,
  checks: LedgerMetaCheck[],
  findings: LedgerMetaFinding[],
): LedgerMetaAuditReport {
  return {
    generatedAt: new Date().toISOString(),
    headersSupplied,
    closeMetaSupplied,
    checks,
    findings,
    summary: {
      checksTotal: checks.length,
      checksPassed: checks.filter((c) => c.status === 'pass').length,
      checksFailed: checks.filter((c) => c.status === 'fail').length,
      checksSkipped: checks.filter((c) => c.status === 'skipped').length,
      criticalCount: findings.filter((f) => f.severity === 'critical').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      infoCount: findings.filter((f) => f.severity === 'info').length,
    },
    scope: {
      description:
        'This audit operates on caller-supplied ledger header and close-metadata records. It never connects to a live node, never modifies data, and treats absent optional fields as grounds for skipping the relevant check rather than reporting a failure. Skipped checks are listed explicitly in the report.',
    },
  };
}
