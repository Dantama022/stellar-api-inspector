// Shared helper for the makeem ledger transaction reports (ISSUE-322..325).
// Input is a JSON artifact (documented in docs/makeem-ledger-tx-reports.md), not native Stellar Core meta.
import fs from 'fs';

export type EnvelopeKind = 'tx_v0' | 'tx' | 'fee_bump';

export interface LedgerTxRecord {
  hash?: string;
  envelopeType?: string;
  operationCount?: number;
  feeBid?: number | string;
  feeCharged?: number | string;
  resultCode?: string;
  operationResultCodes?: string[];
}

export interface LedgerArtifact {
  sequence?: number;
  closeTime?: number | string;
  protocolVersion?: number;
  maxOperationsPerTx?: number;
  transactions?: LedgerTxRecord[];
}

export interface LedgerInput {
  ledgers: LedgerArtifact[];
}

export function parseLedgerInput(raw: string): LedgerInput {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Malformed ledger artifact: invalid JSON');
  }
  const ledgers = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as LedgerInput).ledgers)
      ? (data as LedgerInput).ledgers
      : null;
  if (!ledgers) throw new Error('Malformed ledger artifact: expected {"ledgers": [...]}');
  return { ledgers: ledgers as LedgerArtifact[] };
}

export function loadLedgerInput(file: string): LedgerInput {
  return parseLedgerInput(fs.readFileSync(file, 'utf8'));
}

export function round(n: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function toInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return null;
}
