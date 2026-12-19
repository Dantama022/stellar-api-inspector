/**
 * ISSUE-308: Stellar Core Ledger Transaction Inclusion and Processing Attribution Report
 *
 * Correlates transactions in a supplied ledger transaction set with their processing
 * result metadata. Read-only; nothing is submitted or modified.
 */

export type TxInclusionStatus = 'ok' | 'warning' | 'inconclusive' | 'failed';

/** Minimal transaction record as found in a transaction set or history entry. */
export interface TxRecord {
  /** Transaction hash (hex). Used as the correlation key. */
  hash: string;
  /** Raw XDR envelope, if available. */
  envelopeXdr?: string;
  /** Fee charged in stroops, if known. */
  feeCharged?: number;
  /** Source account, if available. */
  sourceAccount?: string;
}

/** Processing result metadata for a single transaction. */
export interface TxResultRecord {
  /** Transaction hash (hex) — must match TxRecord.hash for correlation. */
  hash: string;
  /** Raw XDR result, if available. */
  resultXdr?: string;
  /** Overall result code, e.g. "txSUCCESS", "txFAILED". */
  resultCode?: string;
  /** Whether the transaction itself was included (true) versus a processing failure. */
  included: boolean;
  /** Whether all operations succeeded. */
  operationsSucceeded?: boolean;
}

/** Attribution entry for a single correlated transaction. */
export interface TxAttributionEntry {
  hash: string;
  sourceAccount?: string;
  inTransactionSet: boolean;
  hasResult: boolean;
  /** true  → included with all operations succeeding
   *  false → included but operations failed
   *  null  → inclusion unclear (result missing or unresolvable) */
  operationsSucceeded: boolean | null;
  resultCode?: string;
  anomaly?: string;
}

export interface LedgerTxInclusionReport {
  status: TxInclusionStatus;
  ledgerSequence: number | null;
  totalInSet: number;
  totalWithResults: number;
  totalCorrelated: number;
  transactions: TxAttributionEntry[];
  findings: string[];
  limitations: string[];
  readOnly: true;
}

const LIMITATIONS: string[] = [
  'Transaction inclusion in a ledger does not imply that all operations succeeded; a transaction can be included while its operations fail.',
  'This report correlates supplied artifacts by transaction hash only; it does not validate operation semantics, sequence numbers, or account authorization.',
  'Duplicate hash detection is limited to the supplied transaction set and result artifacts; on-chain uniqueness is not verified.',
  'XDR envelope and result payloads are not decoded or re-validated; only structural correlation is performed.',
];

function fail(message: string): LedgerTxInclusionReport {
  return {
    status: 'failed',
    ledgerSequence: null,
    totalInSet: 0,
    totalWithResults: 0,
    totalCorrelated: 0,
    transactions: [],
    findings: [message],
    limitations: LIMITATIONS,
    readOnly: true,
  };
}

export interface LedgerTxInclusionInput {
  /** Ledger sequence number, if known. */
  ledgerSequence?: number;
  /** Transaction set members. */
  transactionSet: TxRecord[];
  /** Available processing result records. */
  results: TxResultRecord[];
}

export function reportLedgerTxInclusion(input: LedgerTxInclusionInput): LedgerTxInclusionReport {
  const { transactionSet, results } = input;
  const ledgerSequence = input.ledgerSequence ?? null;

  if (!transactionSet || transactionSet.length === 0) {
    return fail('No transaction set entries supplied; provide at least one transaction record.');
  }

  const findings: string[] = [];

  // Detect duplicate hashes in the transaction set
  const hashCount = new Map<string, number>();
  for (const tx of transactionSet) {
    if (!tx.hash) {
      findings.push('One or more transaction set entries are missing a hash field.');
      continue;
    }
    hashCount.set(tx.hash, (hashCount.get(tx.hash) ?? 0) + 1);
  }
  for (const [hash, count] of hashCount.entries()) {
    if (count > 1) {
      findings.push(
        `Duplicate transaction hash detected in the supplied transaction set: ${hash} appears ${count} times.`,
      );
    }
  }

  // Build a result map keyed by hash
  const resultMap = new Map<string, TxResultRecord>();
  const resultHashCount = new Map<string, number>();
  for (const r of results ?? []) {
    if (!r.hash) continue;
    resultHashCount.set(r.hash, (resultHashCount.get(r.hash) ?? 0) + 1);
    resultMap.set(r.hash, r);
  }
  for (const [hash, count] of resultHashCount.entries()) {
    if (count > 1) {
      findings.push(
        `Duplicate transaction hash detected in the supplied results: ${hash} appears ${count} times.`,
      );
    }
  }

  // Identify result records with no matching transaction set entry
  const setHashes = new Set(transactionSet.map((tx) => tx.hash));
  for (const r of results ?? []) {
    if (r.hash && !setHashes.has(r.hash)) {
      findings.push(
        `Result record for hash ${r.hash} has no corresponding entry in the supplied transaction set.`,
      );
    }
  }

  // Build attribution entries
  const attributions: TxAttributionEntry[] = [];
  for (const tx of transactionSet) {
    if (!tx.hash) continue;
    const result = resultMap.get(tx.hash);
    const hasResult = result !== undefined;

    let operationsSucceeded: boolean | null = null;
    let anomaly: string | undefined;

    if (hasResult) {
      if (!result!.included) {
        anomaly = `Transaction ${tx.hash} is in the set but its result record indicates it was not included.`;
        findings.push(anomaly);
      }
      operationsSucceeded = result!.operationsSucceeded ?? null;
      if (operationsSucceeded === false) {
        findings.push(
          `Transaction ${tx.hash} was included in the ledger but its operations did not all succeed (result: ${result!.resultCode ?? 'unknown'}).`,
        );
      }
    } else {
      anomaly = `Transaction ${tx.hash} is in the set but no corresponding result record was found.`;
      findings.push(anomaly);
    }

    attributions.push({
      hash: tx.hash,
      sourceAccount: tx.sourceAccount,
      inTransactionSet: true,
      hasResult,
      operationsSucceeded,
      resultCode: result?.resultCode,
      anomaly,
    });
  }

  const totalCorrelated = attributions.filter((a) => a.hasResult).length;
  const totalWithResults = (results ?? []).filter((r) => r.hash).length;

  let status: TxInclusionStatus;
  const anomalyCount = attributions.filter((a) => a.anomaly).length;
  if (anomalyCount > 0 || findings.some((f) => f.startsWith('Duplicate'))) {
    status = 'warning';
  } else if (totalCorrelated < transactionSet.length) {
    status = 'inconclusive';
  } else {
    status = 'ok';
  }

  if (findings.length === 0) {
    findings.push(
      `All ${attributions.length} transaction(s) in the set have corresponding result records with no anomalies detected.`,
    );
  }

  return {
    status,
    ledgerSequence,
    totalInSet: transactionSet.length,
    totalWithResults,
    totalCorrelated,
    transactions: attributions,
    findings,
    limitations: LIMITATIONS,
    readOnly: true,
  };
}
