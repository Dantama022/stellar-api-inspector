/**
 * ISSUE-343: Ledger header hash-chain continuity inspector.
 *
 * Checks that each supplied header's previousLedgerHash equals the calculated hash of its
 * immediate predecessor. Missing headers are inconclusive, never mismatches.
 */

import { decodeLedgerHeader, normalizeHash } from './ledger-header-reference';

export type ChainStatus = 'verified' | 'mismatched' | 'inconclusive';

export interface LedgerHeaderInput {
  /** Where the header came from, e.g. "headers.json#2". */
  reference: string;
  xdr: string;
  /** Hash exported next to the header, when the record has one. */
  recordedHash?: string;
}

export interface ChainHeader {
  inputReference: string;
  /** Zero-based position in the supplied input. */
  inputIndex: number;
  ledgerSequence: number;
  ledgerVersion: number;
  calculatedHash: string;
  previousLedgerHash: string;
  recordedHash: string | null;
  recordedHashMatches: boolean | null;
}

export interface ChainRelationship {
  parentSequence: number;
  childSequence: number;
  /** Inputs holding the child header; identical duplicates share one relationship. */
  childReferences: string[];
  parentReferences: string[];
  status: ChainStatus;
  previousLedgerHash: string;
  /** Distinct calculated hashes of the supplied parent headers; empty when none was supplied. */
  parentHashes: string[];
  reason: string;
}

export interface LedgerHashChainReport {
  status: ChainStatus;
  headerCount: number;
  headers: ChainHeader[];
  startingHash: {
    expected: string;
    ledgerSequence: number;
    status: 'verified' | 'mismatched';
  } | null;
  relationships: ChainRelationship[];
  gaps: { fromSequence: number; toSequence: number; missingCount: number }[];
  duplicates: {
    ledgerSequence: number;
    kind: 'identical' | 'conflicting';
    inputReferences: string[];
  }[];
  summary: Record<ChainStatus, number>;
  notes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toHeaderInput(record: unknown, reference: string): LedgerHeaderInput {
  if (typeof record === 'string') return { reference, xdr: record };
  if (isRecord(record)) {
    const encoded = record.header_xdr ?? record.headerXdr ?? record.xdr;
    if (typeof encoded === 'string') {
      return {
        reference,
        xdr: encoded,
        recordedHash: typeof record.hash === 'string' ? record.hash : undefined,
      };
    }
  }
  throw new Error(`${reference}: expected an XDR string or an object with header_xdr or headerXdr.`);
}

/**
 * Reads headers from text: one XDR value per line, or JSON holding a record, an array of
 * records, a Horizon ledgers page, or an RPC getLedgers result.
 */
export function parseLedgerHeaderInputs(text: string, label: string): LedgerHeaderInput[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new Error(`${label}: no ledger headers found.`);

  let records: unknown[];
  if (/^[[{"]/.test(trimmed)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`${label}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (Array.isArray(parsed)) {
      records = parsed;
    } else if (isRecord(parsed)) {
      const embedded = isRecord(parsed._embedded) ? parsed._embedded.records : undefined;
      const result = isRecord(parsed.result) ? parsed.result.ledgers : undefined;
      const list = embedded ?? result ?? parsed.records ?? parsed.ledgers;
      records = Array.isArray(list) ? list : [parsed];
    } else {
      records = [parsed];
    }
  } else {
    records = trimmed.split(/\s*\r?\n\s*/);
  }

  if (records.length === 0) throw new Error(`${label}: no ledger headers found.`);
  return records.map((record, i) =>
    toHeaderInput(record, records.length === 1 ? label : `${label}#${i}`),
  );
}

const unique = (values: string[]): string[] => [...new Set(values)];

export function inspectLedgerHashChain(
  inputs: LedgerHeaderInput[],
  expectedStartingHash?: string,
): LedgerHashChainReport {
  if (inputs.length === 0) throw new Error('At least one ledger header is required.');
  const expected =
    expectedStartingHash === undefined
      ? null
      : normalizeHash(expectedStartingHash, 'Expected starting hash');

  const headers: ChainHeader[] = inputs.map((input, inputIndex) => {
    const decoded = decodeLedgerHeader(input.xdr, input.reference);
    const recordedHash =
      input.recordedHash === undefined
        ? decoded.recordedHash
        : normalizeHash(input.recordedHash, `${input.reference}: recorded hash`);
    return {
      inputReference: input.reference,
      inputIndex,
      ledgerSequence: decoded.ledgerSequence,
      ledgerVersion: decoded.ledgerVersion,
      calculatedHash: decoded.calculatedHash,
      previousLedgerHash: decoded.previousLedgerHash,
      recordedHash,
      recordedHashMatches: recordedHash === null ? null : recordedHash === decoded.calculatedHash,
    };
  });
  headers.sort((a, b) => a.ledgerSequence - b.ledgerSequence || a.inputIndex - b.inputIndex);

  const groups = new Map<number, ChainHeader[]>();
  for (const header of headers) {
    const group = groups.get(header.ledgerSequence);
    if (group) group.push(header);
    else groups.set(header.ledgerSequence, [header]);
  }
  const sequences = [...groups.keys()];

  const duplicates: LedgerHashChainReport['duplicates'] = [];
  const gaps: LedgerHashChainReport['gaps'] = [];
  const relationships: ChainRelationship[] = [];

  sequences.forEach((sequence, position) => {
    const group = groups.get(sequence)!;
    const childHashes = unique(group.map((h) => h.calculatedHash));
    if (group.length > 1) {
      duplicates.push({
        ledgerSequence: sequence,
        kind: childHashes.length === 1 ? 'identical' : 'conflicting',
        inputReferences: group.map((h) => h.inputReference),
      });
    }
    if (position === 0) return;

    const previousSequence = sequences[position - 1];
    if (sequence !== previousSequence + 1) {
      gaps.push({
        fromSequence: previousSequence + 1,
        toSequence: sequence - 1,
        missingCount: sequence - previousSequence - 1,
      });
    }

    const parents = groups.get(sequence - 1) ?? [];
    const parentHashes = unique(parents.map((h) => h.calculatedHash));
    for (const childHash of childHashes) {
      const children = group.filter((h) => h.calculatedHash === childHash);
      const { previousLedgerHash } = children[0];
      const matching = parents.filter((h) => h.calculatedHash === previousLedgerHash);

      let status: ChainStatus;
      let reason: string;
      if (parents.length === 0) {
        status = 'inconclusive';
        reason = `Header for ledger ${sequence - 1} was not supplied.`;
      } else if (matching.length > 0) {
        status = 'verified';
        reason =
          parentHashes.length > 1
            ? 'Parent hash matches one of several conflicting headers for the parent sequence.'
            : 'Parent hash matches the calculated hash of the preceding header.';
      } else {
        status = 'mismatched';
        reason = 'Parent hash does not match any supplied header for the preceding sequence.';
      }
      relationships.push({
        parentSequence: sequence - 1,
        childSequence: sequence,
        childReferences: children.map((h) => h.inputReference),
        parentReferences: (matching.length > 0 ? matching : parents).map((h) => h.inputReference),
        status,
        previousLedgerHash,
        parentHashes,
        reason,
      });
    }
  });

  const startingHash: LedgerHashChainReport['startingHash'] =
    expected === null
      ? null
      : {
          expected,
          ledgerSequence: sequences[0],
          status: groups.get(sequences[0])!.every((h) => h.previousLedgerHash === expected)
            ? 'verified'
            : 'mismatched',
        };

  const summary: Record<ChainStatus, number> = { verified: 0, mismatched: 0, inconclusive: 0 };
  for (const r of relationships) summary[r.status] += 1;

  let status: ChainStatus = 'verified';
  if (
    summary.mismatched > 0 ||
    startingHash?.status === 'mismatched' ||
    headers.some((h) => h.recordedHashMatches === false)
  ) {
    status = 'mismatched';
  } else if (
    summary.inconclusive > 0 ||
    duplicates.some((d) => d.kind === 'conflicting') ||
    (relationships.length === 0 && startingHash === null)
  ) {
    status = 'inconclusive';
  }

  const notes = [
    'Hash continuity shows that the supplied headers are linked; it does not prove network authenticity or consensus validity.',
  ];
  if (startingHash === null) {
    notes.push(
      `The parent reference of the first header (ledger ${sequences[0]}) was not checked; supply an expected starting hash to check it.`,
    );
  }

  return {
    status,
    headerCount: headers.length,
    headers,
    startingHash,
    relationships,
    gaps,
    duplicates,
    summary,
    notes,
  };
}

export function formatLedgerHashChain(r: LedgerHashChainReport): string {
  const lines = [
    'Ledger Header Hash-Chain Continuity',
    `Status: ${r.status}`,
    `Relationships: ${r.summary.verified} verified, ${r.summary.mismatched} mismatched, ${r.summary.inconclusive} inconclusive`,
    '',
    `Headers (${r.headerCount}):`,
  ];
  for (const h of r.headers) {
    lines.push(
      `  Ledger ${h.ledgerSequence} [${h.inputReference}]`,
      `    Calculated hash: ${h.calculatedHash}`,
      `    Previous hash:   ${h.previousLedgerHash}`,
    );
    if (h.recordedHashMatches === false) {
      lines.push(`    Recorded hash does not match the calculated hash: ${h.recordedHash}`);
    }
  }
  if (r.startingHash) {
    lines.push(
      '',
      `Starting hash (ledger ${r.startingHash.ledgerSequence}): ${r.startingHash.status}, expected ${r.startingHash.expected}`,
    );
  }
  if (r.relationships.length > 0) lines.push('', 'Relationships:');
  for (const rel of r.relationships) {
    lines.push(
      `  ${rel.parentSequence} -> ${rel.childSequence} [${rel.childReferences.join(', ')}]: ${rel.status} - ${rel.reason}`,
    );
  }
  if (r.gaps.length > 0) lines.push('', 'Missing ledgers:');
  for (const g of r.gaps) {
    lines.push(`  ${g.fromSequence}-${g.toSequence} (${g.missingCount})`);
  }
  if (r.duplicates.length > 0) lines.push('', 'Duplicate sequences:');
  for (const d of r.duplicates) {
    lines.push(`  ${d.ledgerSequence}: ${d.kind} [${d.inputReferences.join(', ')}]`);
  }
  lines.push('', ...r.notes.map((n) => `Note: ${n}`));
  return lines.join('\n');
}
