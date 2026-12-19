/**
 * Stellar Core Ledger State Archive Export and Offline Verification Bundle
 *
 * ISSUE-439: Add Stellar Core Ledger State Archive Export and Offline Verification Bundle
 *
 * Creates portable offline verification bundles from selected Stellar Core
 * ledger data. Accepts a caller-supplied ledger range and a set of ledger
 * artifacts (headers, transaction sets, transaction results, ledger close
 * metadata), then packages them with a manifest describing their source,
 * network identity, ledger sequences, and available hash references.
 *
 * The bundle is designed to support offline structural validation and hash
 * verification using existing Stellar XDR utilities.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live node connections are opened.
 * - No data is modified.
 * - Missing artifacts are clearly identified in the manifest; they do not
 *   cause silent failures.
 * - The bundle is never implied to represent a complete Stellar network state
 *   or a full archival backup.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A ledger header artifact.
 */
export interface LedgerHeaderArtifact {
  ledgerSeq: number;
  /** Hex-encoded hash of this ledger header, if available. */
  ledgerHash?: string;
  /** Hex-encoded hash of the previous ledger header, if available. */
  previousLedgerHash?: string;
  /** Close time as Unix epoch seconds, if available. */
  closeTime?: number;
  /** Protocol version, if available. */
  ledgerVersion?: number;
  /**
   * Raw XDR base64-encoded LedgerHeader, if available.
   * When present it is included in the bundle for offline XDR re-inspection.
   */
  xdrBase64?: string;
}

/**
 * A transaction set artifact for a specific ledger.
 */
export interface TxSetArtifact {
  ledgerSeq: number;
  /** Number of transactions in this set, if known. */
  txCount?: number;
  /**
   * Hash of the transaction set (hex), if available.
   * This is the value committed to in the ledger header.
   */
  txSetHash?: string;
  /** Raw XDR base64-encoded GeneralizedTransactionSet or TransactionSet. */
  xdrBase64?: string;
}

/**
 * Transaction result set artifact for a specific ledger.
 */
export interface TxResultSetArtifact {
  ledgerSeq: number;
  /** Number of transaction results in this set. */
  resultCount?: number;
  /**
   * Hash of the transaction result set (hex), if available.
   */
  txResultSetHash?: string;
  /** Raw XDR base64-encoded TransactionResultSet. */
  xdrBase64?: string;
}

/**
 * Ledger close metadata artifact.
 */
export interface LedgerCloseMetaArtifact {
  ledgerSeq: number;
  /** Ledger hash as reported in the metadata, if available. */
  ledgerHash?: string;
  /** Number of transaction results included in this metadata. */
  txResultCount?: number;
  /** Raw XDR base64-encoded LedgerCloseMeta. */
  xdrBase64?: string;
}

/**
 * Source identity of the node or export tool that produced the artifacts.
 */
export interface BundleSourceIdentity {
  /** Network passphrase identifying the Stellar network. */
  networkPassphrase?: string;
  /** Stellar Core version at the time of export. */
  coreVersion?: string;
  /** Hostname or label of the originating node. */
  nodeLabel?: string;
  /** ISO-8601 timestamp when the export was performed. */
  exportedAt?: string;
}

export interface LedgerArchiveExportOptions {
  /**
   * Inclusive ledger range to include in the bundle.
   * Artifacts outside this range are ignored.
   */
  ledgerRange: { first: number; last: number };
  /** Source identity metadata for the manifest. */
  source?: BundleSourceIdentity;
  /** Ledger header artifacts. */
  headers?: LedgerHeaderArtifact[];
  /** Transaction set artifacts. */
  txSets?: TxSetArtifact[];
  /** Transaction result set artifacts. */
  txResultSets?: TxResultSetArtifact[];
  /** Ledger close metadata artifacts. */
  closeMeta?: LedgerCloseMetaArtifact[];
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type ArtifactStatus = 'present' | 'missing' | 'partial';
export type VerificationStatus = 'pass' | 'fail' | 'skipped';

export interface ManifestEntry {
  ledgerSeq: number;
  headerStatus: ArtifactStatus;
  txSetStatus: ArtifactStatus;
  txResultSetStatus: ArtifactStatus;
  closeMetaStatus: ArtifactStatus;
  /** Ledger hash from the header, used as the primary reference hash. */
  ledgerHash?: string;
  /** Whether the close-meta hash agrees with the header hash (skipped when either is absent). */
  hashVerification: VerificationStatus;
  hashVerificationNote?: string;
}

export interface BundleArtifactCollection {
  headers: LedgerHeaderArtifact[];
  txSets: TxSetArtifact[];
  txResultSets: TxResultSetArtifact[];
  closeMeta: LedgerCloseMetaArtifact[];
}

export interface BundleManifest {
  formatVersion: '1.0';
  generatedAt: string;
  source: BundleSourceIdentity;
  ledgerRange: { first: number; last: number };
  expectedLedgerCount: number;
  entries: ManifestEntry[];
  missingLedgerSeqs: number[];
  completenessNote: string;
}

export type ArchiveFindingSeverity = 'info' | 'warning' | 'error';

export interface ArchiveFinding {
  id: string;
  severity: ArchiveFindingSeverity;
  category:
    | 'missing-artifacts'
    | 'hash-mismatch'
    | 'incomplete-range'
    | 'no-artifacts'
    | 'invalid-range'
    | 'note';
  ledgerSeq?: number;
  title: string;
  description: string;
}

export interface LedgerArchiveExportReport {
  generatedAt: string;
  manifest: BundleManifest;
  artifacts: BundleArtifactCollection;
  findings: ArchiveFinding[];
  summary: {
    ledgersRequested: number;
    ledgersWithAnyArtifact: number;
    ledgersFullyCovered: number;
    missingCount: number;
    hashVerificationPassed: number;
    hashVerificationFailed: number;
    hashVerificationSkipped: number;
    warningCount: number;
    errorCount: number;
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

function allSeqsInRange(first: number, last: number): number[] {
  const seqs: number[] = [];
  for (let s = first; s <= last; s++) seqs.push(s);
  return seqs;
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runLedgerArchiveExport(
  options: LedgerArchiveExportOptions,
): LedgerArchiveExportReport {
  const findings: ArchiveFinding[] = [];
  const { ledgerRange } = options;

  // Validate range
  if (
    typeof ledgerRange.first !== 'number' ||
    typeof ledgerRange.last !== 'number' ||
    ledgerRange.first > ledgerRange.last ||
    ledgerRange.first < 1
  ) {
    findings.push({
      id: 'invalid-range',
      severity: 'error',
      category: 'invalid-range',
      title: 'Invalid ledger range',
      description: `The supplied ledger range [${ledgerRange.first}, ${ledgerRange.last}] is invalid. "first" must be >= 1 and <= "last".`,
    });
    return buildEmptyReport(options, findings);
  }

  const allSeqs = allSeqsInRange(ledgerRange.first, ledgerRange.last);
  const expectedCount = allSeqs.length;

  // Index artifacts by ledgerSeq (filter to range)
  const inRange = (seq: number) => seq >= ledgerRange.first && seq <= ledgerRange.last;

  const headersBySeq = new Map<number, LedgerHeaderArtifact>();
  for (const h of options.headers ?? []) {
    if (inRange(h.ledgerSeq)) headersBySeq.set(h.ledgerSeq, h);
  }

  const txSetsBySeq = new Map<number, TxSetArtifact>();
  for (const t of options.txSets ?? []) {
    if (inRange(t.ledgerSeq)) txSetsBySeq.set(t.ledgerSeq, t);
  }

  const txResultsBySeq = new Map<number, TxResultSetArtifact>();
  for (const r of options.txResultSets ?? []) {
    if (inRange(r.ledgerSeq)) txResultsBySeq.set(r.ledgerSeq, r);
  }

  const closeMetaBySeq = new Map<number, LedgerCloseMetaArtifact>();
  for (const m of options.closeMeta ?? []) {
    if (inRange(m.ledgerSeq)) closeMetaBySeq.set(m.ledgerSeq, m);
  }

  // Check for complete emptiness
  if (
    headersBySeq.size === 0 &&
    txSetsBySeq.size === 0 &&
    txResultsBySeq.size === 0 &&
    closeMetaBySeq.size === 0
  ) {
    findings.push({
      id: 'no-artifacts',
      severity: 'warning',
      category: 'no-artifacts',
      title: 'No artifacts supplied for the requested ledger range',
      description: `No header, transaction set, transaction result, or close-metadata artifacts were found in the range [${ledgerRange.first}, ${ledgerRange.last}]. Supply artifacts from a Stellar Core local export or XDR files.`,
    });
  }

  // -------------------------------------------------------------------------
  // Build manifest entries
  // -------------------------------------------------------------------------
  const entries: ManifestEntry[] = [];
  const missingSeqs: number[] = [];
  let hashPassCount = 0;
  let hashFailCount = 0;
  let hashSkipCount = 0;

  for (const seq of allSeqs) {
    const header = headersBySeq.get(seq);
    const txSet = txSetsBySeq.get(seq);
    const txResult = txResultsBySeq.get(seq);
    const meta = closeMetaBySeq.get(seq);

    const hasAny = !!(header || txSet || txResult || meta);
    if (!hasAny) missingSeqs.push(seq);

    // Header status
    const headerStatus: ArtifactStatus = header
      ? header.xdrBase64
        ? 'present'
        : 'partial'
      : 'missing';
    const txSetStatus: ArtifactStatus = txSet
      ? txSet.xdrBase64
        ? 'present'
        : 'partial'
      : 'missing';
    const txResultStatus: ArtifactStatus = txResult
      ? txResult.xdrBase64
        ? 'present'
        : 'partial'
      : 'missing';
    const closeMetaStatus: ArtifactStatus = meta
      ? meta.xdrBase64
        ? 'present'
        : 'partial'
      : 'missing';

    // Hash verification: compare header.ledgerHash vs closeMeta.ledgerHash
    let hashVerification: VerificationStatus = 'skipped';
    let hashVerificationNote: string | undefined;

    if (header?.ledgerHash && meta?.ledgerHash) {
      if (normalizeHash(header.ledgerHash) === normalizeHash(meta.ledgerHash)) {
        hashVerification = 'pass';
        hashPassCount++;
      } else {
        hashVerification = 'fail';
        hashFailCount++;
        findings.push({
          id: `hash-mismatch-${seq}`,
          severity: 'error',
          category: 'hash-mismatch',
          ledgerSeq: seq,
          title: `Ledger hash mismatch at sequence ${seq}`,
          description: `Header reports hash "${header.ledgerHash}" but close-meta reports "${meta.ledgerHash}" for ledger ${seq}. These values must agree. This may indicate a corrupted export or mismatched artifacts.`,
        });
        hashVerificationNote = `header="${header.ledgerHash}" vs meta="${meta.ledgerHash}"`;
      }
    } else {
      hashSkipCount++;
      hashVerificationNote =
        !header?.ledgerHash && !meta?.ledgerHash
          ? 'Neither header nor close-meta hash available'
          : !header?.ledgerHash
          ? 'Header hash not available'
          : 'Close-meta hash not available';
    }

    entries.push({
      ledgerSeq: seq,
      headerStatus,
      txSetStatus,
      txResultStatus,
      closeMetaStatus,
      ledgerHash: header?.ledgerHash,
      hashVerification,
      hashVerificationNote,
    });
  }

  // -------------------------------------------------------------------------
  // Range completeness findings
  // -------------------------------------------------------------------------
  if (missingSeqs.length > 0) {
    const pct = ((missingSeqs.length / expectedCount) * 100).toFixed(0);
    findings.push({
      id: 'incomplete-range',
      severity: 'warning',
      category: 'incomplete-range',
      title: `${missingSeqs.length} of ${expectedCount} ledger(s) have no artifacts`,
      description: `${pct}% of the requested ledger range [${ledgerRange.first}, ${ledgerRange.last}] has no artifacts. Missing sequences: ${
        missingSeqs.length <= 10
          ? missingSeqs.join(', ')
          : missingSeqs.slice(0, 10).join(', ') + ` … and ${missingSeqs.length - 10} more`
      }. The bundle cannot be used for complete sequential verification of the missing ledgers.`,
    });
  }

  // Partial artifacts (hash/metadata present but no XDR)
  const partialCount = entries.filter(
    (e) =>
      e.headerStatus === 'partial' ||
      e.txSetStatus === 'partial' ||
      e.txResultStatus === 'partial' ||
      e.closeMetaStatus === 'partial',
  ).length;
  if (partialCount > 0) {
    findings.push({
      id: 'partial-artifacts',
      severity: 'info',
      category: 'missing-artifacts',
      title: `${partialCount} ledger(s) have metadata but no XDR payload`,
      description: `${partialCount} ledger(s) have hash or count metadata available but no raw XDR. Offline XDR re-inspection will not be possible for these entries. Include the base64 XDR fields to enable full structural validation.`,
    });
  }

  // -------------------------------------------------------------------------
  // Assemble bundle artifacts (only records within range)
  // -------------------------------------------------------------------------
  const bundleArtifacts: BundleArtifactCollection = {
    headers: [...headersBySeq.values()],
    txSets: [...txSetsBySeq.values()],
    txResultSets: [...txResultsBySeq.values()],
    closeMeta: [...closeMetaBySeq.values()],
  };

  // -------------------------------------------------------------------------
  // Fully-covered ledgers: all four artifact types present
  // -------------------------------------------------------------------------
  const fullyCovered = entries.filter(
    (e) =>
      e.headerStatus !== 'missing' &&
      e.txSetStatus !== 'missing' &&
      e.txResultStatus !== 'missing' &&
      e.closeMetaStatus !== 'missing',
  ).length;

  const ledgersWithAny = entries.filter(
    (e) =>
      e.headerStatus !== 'missing' ||
      e.txSetStatus !== 'missing' ||
      e.txResultStatus !== 'missing' ||
      e.closeMetaStatus !== 'missing',
  ).length;

  // -------------------------------------------------------------------------
  // Manifest
  // -------------------------------------------------------------------------
  const manifest: BundleManifest = {
    formatVersion: '1.0',
    generatedAt: new Date().toISOString(),
    source: options.source ?? {},
    ledgerRange,
    expectedLedgerCount: expectedCount,
    entries,
    missingLedgerSeqs: missingSeqs,
    completenessNote:
      missingSeqs.length === 0
        ? 'All requested ledger sequences have at least one artifact present.'
        : `${missingSeqs.length} ledger sequence(s) in the requested range have no artifacts. This bundle does not represent a complete or contiguous ledger archive and must not be treated as a full archival backup or complete network state snapshot.`,
  };

  return {
    generatedAt: new Date().toISOString(),
    manifest,
    artifacts: bundleArtifacts,
    findings,
    summary: {
      ledgersRequested: expectedCount,
      ledgersWithAnyArtifact: ledgersWithAny,
      ledgersFullyCovered: fullyCovered,
      missingCount: missingSeqs.length,
      hashVerificationPassed: hashPassCount,
      hashVerificationFailed: hashFailCount,
      hashVerificationSkipped: hashSkipCount,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: {
      description:
        'This utility operates on caller-supplied ledger artifacts only. It never connects to a live Stellar Core node. Missing artifacts are explicitly identified in the manifest and do not cause silent failures. The resulting bundle supports offline structural validation and hash verification using Stellar XDR utilities; it does not represent a complete Stellar network state or a full archival backup. Any gaps in the requested ledger range are listed in the manifest missingLedgerSeqs field.',
    },
  };
}

function buildEmptyReport(
  options: LedgerArchiveExportOptions,
  findings: ArchiveFinding[],
): LedgerArchiveExportReport {
  const manifest: BundleManifest = {
    formatVersion: '1.0',
    generatedAt: new Date().toISOString(),
    source: options.source ?? {},
    ledgerRange: options.ledgerRange,
    expectedLedgerCount: 0,
    entries: [],
    missingLedgerSeqs: [],
    completenessNote: 'Bundle could not be created due to errors. See findings for details.',
  };
  return {
    generatedAt: new Date().toISOString(),
    manifest,
    artifacts: { headers: [], txSets: [], txResultSets: [], closeMeta: [] },
    findings,
    summary: {
      ledgersRequested: 0,
      ledgersWithAnyArtifact: 0,
      ledgersFullyCovered: 0,
      missingCount: 0,
      hashVerificationPassed: 0,
      hashVerificationFailed: 0,
      hashVerificationSkipped: 0,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: {
      description:
        'This utility operates on caller-supplied ledger artifacts only. It never connects to a live Stellar Core node.',
    },
  };
}
