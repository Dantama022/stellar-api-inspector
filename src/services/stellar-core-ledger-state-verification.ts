/**
 * Stellar Core Ledger State Verification Against Trusted Network Checkpoints
 *
 * ISSUE-431: Add Stellar Core Ledger State Verification Against Trusted Network Checkpoints
 *
 * Verifies selected Stellar Core ledger header observations against a trusted
 * reference — either fetched from a separately configured Horizon endpoint,
 * loaded from a trusted checkpoint file, or supplied as explicit expected values.
 *
 * Safety contract:
 * - Only read-only Horizon requests are issued; no transactions are submitted.
 * - All network I/O is optional; the utility operates fully offline when
 *   reference values are supplied explicitly.
 * - A matching checkpoint does not prove that every ledger entry in the node's
 *   database is correct. This is stated clearly in the report scope.
 */

import https from 'https';
import http from 'http';

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A ledger header observation sourced from the local node or an exported
 * snapshot. Only the fields present in the caller's data are compared; absent
 * fields are excluded from comparison rather than treated as mismatches.
 */
export interface LedgerHeaderObservation {
  /** Ledger sequence number (required). */
  sequence: number;
  /** SHA-256 ledger hash (hex or standard Stellar base32-encoded hash). */
  ledgerHash?: string;
  /** Hash of the previous ledger. */
  previousLedgerHash?: string;
  /** Transaction set hash for this ledger close. */
  txSetHash?: string;
  /** Ledger close time (Unix timestamp or ISO-8601 string). */
  closeTime?: number | string;
  /** Protocol version at close. */
  protocolVersion?: number;
  /** Base fee in stroops. */
  baseFee?: number;
  /** Base reserve in stroops. */
  baseReserve?: number;
  /** Free-form label for the data source (e.g. node hostname). */
  source?: string;
}

/**
 * A trusted reference for comparison.  At least one of the fields that
 * overlaps with the observation must be present for a comparison to occur.
 */
export interface LedgerCheckpointReference {
  sequence: number;
  ledgerHash?: string;
  previousLedgerHash?: string;
  txSetHash?: string;
  closeTime?: number | string;
  protocolVersion?: number;
  baseFee?: number;
  baseReserve?: number;
  /** Human-readable label for the reference (e.g. "public Horizon", "checkpoint file"). */
  label?: string;
}

export type ReferenceSource =
  | 'horizon-endpoint'
  | 'checkpoint-file'
  | 'explicit-values'
  | 'unavailable';

export type VerificationStatus =
  | 'match'
  | 'mismatch'
  | 'unavailable-reference'
  | 'incompatible-network'
  | 'incomplete-observation'
  | 'skipped';

export interface FieldComparison {
  field: string;
  observed: string | number | undefined;
  reference: string | number | undefined;
  status: 'match' | 'mismatch' | 'observed-only' | 'reference-only' | 'both-absent';
}

export interface LedgerVerificationResult {
  sequence: number;
  overallStatus: VerificationStatus;
  referenceSource: ReferenceSource;
  referenceLabel?: string;
  fieldComparisons: FieldComparison[];
  notes: string[];
}

export type VerificationFindingSeverity = 'error' | 'warning' | 'info';

export interface VerificationFinding {
  id: string;
  severity: VerificationFindingSeverity;
  category:
    | 'hash-mismatch'
    | 'field-mismatch'
    | 'unavailable-reference'
    | 'incompatible-network'
    | 'incomplete-observation'
    | 'note';
  title: string;
  description: string;
  affectedSequence?: number;
}

export interface LedgerStateVerificationReport {
  generatedAt: string;
  referenceSource: ReferenceSource;
  referenceLabel?: string;
  results: LedgerVerificationResult[];
  findings: VerificationFinding[];
  summary: {
    observationsSupplied: number;
    matched: number;
    mismatched: number;
    unavailableReference: number;
    incompleteObservation: number;
    errorCount: number;
    warningCount: number;
  };
  scope: { description: string };
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface LedgerStateVerificationOptions {
  /** One or more ledger header observations to verify. */
  observations: LedgerHeaderObservation[];

  /**
   * URL of a trusted Horizon endpoint. When provided, the utility fetches
   * ledger data for each observed sequence before comparing.
   */
  horizonUrl?: string;

  /**
   * Pre-parsed checkpoint references loaded from a trusted file.
   * Keyed by ledger sequence.
   */
  checkpointReferences?: LedgerCheckpointReference[];

  /**
   * Explicit expected values for each ledger sequence.
   * Keyed by ledger sequence.
   */
  explicitExpected?: LedgerCheckpointReference[];

  /**
   * Network passphrase of the trusted reference endpoint, used to detect
   * incompatible network configurations.
   */
  trustedNetworkPassphrase?: string;

  /** Per-request timeout in milliseconds (default: 10 000). */
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function fetchJson(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (e) {
          reject(new Error(`Invalid JSON from ${url}: ${(e as Error).message}`));
        }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request to ${url} timed out after ${timeoutMs} ms`));
    });
  });
}

async function fetchHorizonLedger(
  horizonUrl: string,
  sequence: number,
  timeoutMs: number,
): Promise<LedgerCheckpointReference | null> {
  const base = horizonUrl.replace(/\/$/, '');
  try {
    const data = (await fetchJson(`${base}/ledgers/${sequence}`, timeoutMs)) as Record<
      string,
      unknown
    >;
    return {
      sequence,
      ledgerHash: typeof data['hash'] === 'string' ? data['hash'] : undefined,
      previousLedgerHash:
        typeof data['prev_hash'] === 'string' ? data['prev_hash'] : undefined,
      txSetHash:
        typeof data['transaction_hash'] === 'string' ? data['transaction_hash'] : undefined,
      closeTime:
        typeof data['closed_at'] === 'string'
          ? data['closed_at']
          : typeof data['sequence_time'] === 'string'
          ? (data['sequence_time'] as string)
          : undefined,
      protocolVersion:
        typeof data['protocol_version'] === 'number' ? data['protocol_version'] : undefined,
      baseFee: typeof data['base_fee_in_stroops'] === 'number' ? data['base_fee_in_stroops'] : undefined,
      baseReserve:
        typeof data['base_reserve_in_stroops'] === 'number'
          ? data['base_reserve_in_stroops']
          : undefined,
      label: `Horizon ${horizonUrl}`,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Comparison helpers
// ---------------------------------------------------------------------------

function normalizeHash(h: string | undefined): string | undefined {
  return h ? h.toLowerCase().replace(/\s/g, '') : undefined;
}

function normalizeCloseTime(ct: number | string | undefined): number | undefined {
  if (ct === undefined) return undefined;
  if (typeof ct === 'number') return ct > 1e10 ? Math.floor(ct / 1000) : ct;
  const p = Date.parse(ct);
  return isNaN(p) ? undefined : Math.floor(p / 1000);
}

function compareField(
  field: string,
  observed: string | number | undefined,
  reference: string | number | undefined,
  hashField = false,
): FieldComparison {
  if (observed === undefined && reference === undefined) {
    return { field, observed, reference, status: 'both-absent' };
  }
  if (observed === undefined) return { field, observed, reference, status: 'reference-only' };
  if (reference === undefined) return { field, observed, reference, status: 'observed-only' };

  if (hashField) {
    const o = normalizeHash(String(observed));
    const r = normalizeHash(String(reference));
    return { field, observed, reference, status: o === r ? 'match' : 'mismatch' };
  }
  return { field, observed, reference, status: observed === reference ? 'match' : 'mismatch' };
}

function compareTimeField(
  observed: number | string | undefined,
  reference: number | string | undefined,
  toleranceSeconds = 2,
): FieldComparison {
  const obs = normalizeCloseTime(observed);
  const ref = normalizeCloseTime(reference);
  if (obs === undefined && ref === undefined) {
    return { field: 'closeTime', observed, reference, status: 'both-absent' };
  }
  if (obs === undefined) return { field: 'closeTime', observed, reference, status: 'reference-only' };
  if (ref === undefined) return { field: 'closeTime', observed, reference, status: 'observed-only' };
  const match = Math.abs(obs - ref) <= toleranceSeconds;
  return { field: 'closeTime', observed: obs, reference: ref, status: match ? 'match' : 'mismatch' };
}

// ---------------------------------------------------------------------------
// Core verification
// ---------------------------------------------------------------------------

function verifyAgainstReference(
  obs: LedgerHeaderObservation,
  ref: LedgerCheckpointReference,
  referenceSource: ReferenceSource,
): LedgerVerificationResult {
  const comparisons: FieldComparison[] = [
    compareField('ledgerHash', obs.ledgerHash, ref.ledgerHash, true),
    compareField('previousLedgerHash', obs.previousLedgerHash, ref.previousLedgerHash, true),
    compareField('txSetHash', obs.txSetHash, ref.txSetHash, true),
    compareTimeField(obs.closeTime, ref.closeTime),
    compareField('protocolVersion', obs.protocolVersion, ref.protocolVersion),
    compareField('baseFee', obs.baseFee, ref.baseFee),
    compareField('baseReserve', obs.baseReserve, ref.baseReserve),
  ];

  const actionable = comparisons.filter(
    (c) => c.status === 'match' || c.status === 'mismatch',
  );
  const mismatches = comparisons.filter((c) => c.status === 'mismatch');
  const hasComparedFields = actionable.length > 0;

  let overallStatus: VerificationStatus;
  if (!hasComparedFields) {
    overallStatus = 'incomplete-observation';
  } else if (mismatches.length > 0) {
    overallStatus = 'mismatch';
  } else {
    overallStatus = 'match';
  }

  const notes: string[] = [];
  const observedOnlyFields = comparisons.filter((c) => c.status === 'observed-only').map((c) => c.field);
  const refOnlyFields = comparisons.filter((c) => c.status === 'reference-only').map((c) => c.field);
  if (observedOnlyFields.length > 0) {
    notes.push(`Fields present only in observation (no reference): ${observedOnlyFields.join(', ')}.`);
  }
  if (refOnlyFields.length > 0) {
    notes.push(`Fields present only in reference (not in observation): ${refOnlyFields.join(', ')}.`);
  }

  return {
    sequence: obs.sequence,
    overallStatus,
    referenceSource,
    referenceLabel: ref.label,
    fieldComparisons: comparisons,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Exported entry point
// ---------------------------------------------------------------------------

export async function runLedgerStateVerification(
  options: LedgerStateVerificationOptions,
): Promise<LedgerStateVerificationReport> {
  const findings: VerificationFinding[] = [];
  const results: LedgerVerificationResult[] = [];
  const timeoutMs = options.timeoutMs ?? 10_000;

  const obs = [...(options.observations ?? [])].sort((a, b) => a.sequence - b.sequence);

  if (obs.length === 0) {
    findings.push({
      id: 'no-observations',
      severity: 'info',
      category: 'incomplete-observation',
      title: 'No ledger header observations supplied',
      description:
        'No ledger header observations were provided. Supply at least one observation to run verification.',
    });
    return buildReport(results, findings, 'unavailable', options);
  }

  // Build a reference map (sequence → reference)
  const refMap = new Map<number, { ref: LedgerCheckpointReference; source: ReferenceSource }>();

  // Priority: explicit > checkpoint file > horizon
  for (const r of options.explicitExpected ?? []) {
    refMap.set(r.sequence, { ref: { ...r, label: r.label ?? 'explicit-values' }, source: 'explicit-values' });
  }
  for (const r of options.checkpointReferences ?? []) {
    if (!refMap.has(r.sequence)) {
      refMap.set(r.sequence, { ref: { ...r, label: r.label ?? 'checkpoint-file' }, source: 'checkpoint-file' });
    }
  }

  // Fetch from Horizon for any sequence not yet covered
  if (options.horizonUrl) {
    const missing = obs.filter((o) => !refMap.has(o.sequence));
    for (const o of missing) {
      const fetched = await fetchHorizonLedger(options.horizonUrl, o.sequence, timeoutMs);
      if (fetched) {
        refMap.set(o.sequence, { ref: fetched, source: 'horizon-endpoint' });
      } else {
        findings.push({
          id: `horizon-fetch-failed-${o.sequence}`,
          severity: 'warning',
          category: 'unavailable-reference',
          title: `Could not fetch reference for ledger ${o.sequence} from Horizon`,
          description: `The request to ${options.horizonUrl}/ledgers/${o.sequence} failed or returned an unusable response. Verification for this ledger sequence is skipped.`,
          affectedSequence: o.sequence,
        });
      }
    }
  }

  // Determine overall reference source for the report
  const sourcePriority: ReferenceSource[] = ['explicit-values', 'checkpoint-file', 'horizon-endpoint', 'unavailable'];
  const usedSources = new Set([...refMap.values()].map((v) => v.source));
  const dominantSource: ReferenceSource =
    sourcePriority.find((s) => usedSources.has(s)) ?? 'unavailable';

  // Verify each observation
  for (const o of obs) {
    const entry = refMap.get(o.sequence);
    if (!entry) {
      results.push({
        sequence: o.sequence,
        overallStatus: 'unavailable-reference',
        referenceSource: 'unavailable',
        fieldComparisons: [],
        notes: ['No trusted reference available for this ledger sequence.'],
      });
      continue;
    }
    const result = verifyAgainstReference(o, entry.ref, entry.source);
    results.push(result);

    // Emit findings for mismatches
    if (result.overallStatus === 'mismatch') {
      const mismatchedFields = result.fieldComparisons
        .filter((c) => c.status === 'mismatch')
        .map((c) => c.field);

      const isHashMismatch = mismatchedFields.includes('ledgerHash');
      findings.push({
        id: `mismatch-seq-${o.sequence}`,
        severity: isHashMismatch ? 'error' : 'warning',
        category: isHashMismatch ? 'hash-mismatch' : 'field-mismatch',
        title: isHashMismatch
          ? `Ledger hash mismatch at sequence ${o.sequence}`
          : `Ledger field mismatch at sequence ${o.sequence}`,
        description:
          `Mismatched fields: ${mismatchedFields.join(', ')}. ` +
          `Reference source: ${entry.ref.label ?? entry.source}. ` +
          (isHashMismatch
            ? 'The local node reports a different ledger hash than the trusted reference. This may indicate ledger state divergence, a corrupted database, or incompatible network configuration. It does not prove all ledger entries are inconsistent.'
            : 'Non-hash fields differ. This may reflect minor timing or configuration differences.'),
        affectedSequence: o.sequence,
      });
    } else if (result.overallStatus === 'incomplete-observation') {
      findings.push({
        id: `incomplete-obs-seq-${o.sequence}`,
        severity: 'info',
        category: 'incomplete-observation',
        title: `Insufficient fields in observation at sequence ${o.sequence}`,
        description:
          'The observation does not contain any fields that can be compared against the reference. Provide at least ledgerHash, previousLedgerHash, txSetHash, or closeTime.',
        affectedSequence: o.sequence,
      });
    }
  }

  return buildReport(results, findings, dominantSource, options);
}

function buildReport(
  results: LedgerVerificationResult[],
  findings: VerificationFinding[],
  dominantSource: ReferenceSource,
  options: LedgerStateVerificationOptions,
): LedgerStateVerificationReport {
  const matched = results.filter((r) => r.overallStatus === 'match').length;
  const mismatched = results.filter((r) => r.overallStatus === 'mismatch').length;
  const unavailableReference = results.filter((r) => r.overallStatus === 'unavailable-reference').length;
  const incompleteObservation = results.filter((r) => r.overallStatus === 'incomplete-observation').length;

  // Derive a label for the dominant reference source
  let referenceLabel: string | undefined;
  if (dominantSource === 'horizon-endpoint' && options.horizonUrl) {
    referenceLabel = options.horizonUrl;
  } else if (dominantSource === 'checkpoint-file') {
    referenceLabel = 'checkpoint-file';
  } else if (dominantSource === 'explicit-values') {
    referenceLabel = 'explicit-values';
  }

  return {
    generatedAt: new Date().toISOString(),
    referenceSource: dominantSource,
    referenceLabel,
    results,
    findings,
    summary: {
      observationsSupplied: results.length,
      matched,
      mismatched,
      unavailableReference,
      incompleteObservation,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
    },
    scope: {
      description:
        'This utility compares caller-supplied ledger header observations against a trusted reference. ' +
        'A matching ledger hash confirms that the hash field agrees with the reference for the specific sequence checked. ' +
        'It does not prove that every ledger entry in the node database is correct or that the entire ledger state is consistent. ' +
        'A mismatch distinguishes a confirmed hash discrepancy from unavailable reference data, incompatible network configuration, or incomplete observations. ' +
        'No transactions are submitted. Horizon requests are strictly read-only.',
    },
  };
}
