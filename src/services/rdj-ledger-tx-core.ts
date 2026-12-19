import { FeeBumpTransaction, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk';

/** A transaction entry: a bare base64 envelope, or an envelope with an optional charged fee (stroops). */
export type ArtifactTx = string | { envelope: string; feeCharged?: string | number };

export interface LedgerTxArtifact {
  ledger: number;
  transactions: ArtifactTx[];
}

export interface DecodedTx {
  ledger: number;
  index: number;
  hash: string;
  isFeeBump: boolean;
  /** Outer envelope type name, e.g. envelopeTypeTx, envelopeTypeTxV0, envelopeTypeTxFeeBump. */
  outerType: string;
  innerType?: string;
  /** Source account of the (inner) transaction. */
  source: string;
  feePayer?: string;
  /** Fee bid (outer bid for fee-bump transactions). Never a charged fee. */
  feeBid: number;
  /** Charged fee as supplied in the artifact; null when unavailable. */
  feeCharged: number | null;
  memoType: string;
  memoValue: string | null;
  operationCount: number;
  operationSources: string[];
}

export interface Unresolved {
  ledger: number;
  index: number;
  reason: string;
}

export function parseLedgerTxArtifacts(json: string): LedgerTxArtifact[] {
  const raw = JSON.parse(json);
  return (Array.isArray(raw) ? raw : [raw]).map((a: Partial<LedgerTxArtifact>) => {
    if (!a || typeof a.ledger !== 'number' || !Array.isArray(a.transactions)) {
      throw new Error('Invalid ledger artifact: expected {"ledger": number, "transactions": [envelopeXdr | {envelope, feeCharged?}, ...]}.');
    }
    return a as LedgerTxArtifact;
  });
}

function memoToString(tx: Transaction): { type: string; value: string | null } {
  const m = tx.memo;
  if (m.type === 'none') return { type: 'none', value: null };
  const v = m.value as unknown;
  if (v === null || v === undefined) return { type: m.type, value: null };
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { type: m.type, value: Buffer.from(v).toString('hex') };
  return { type: m.type, value: String(v) };
}

export function decodeArtifactTx(
  ledger: number,
  index: number,
  entry: ArtifactTx,
  networkPassphrase: string,
): DecodedTx | Unresolved {
  const envelope = typeof entry === 'string' ? entry : entry?.envelope;
  if (typeof envelope !== 'string') return { ledger, index, reason: 'Incomplete transaction entry: missing envelope XDR' };
  let outerType: string;
  let parsed: Transaction | FeeBumpTransaction;
  try {
    outerType = xdr.TransactionEnvelope.fromXDR(envelope, 'base64').switch().name;
    parsed = TransactionBuilder.fromXDR(envelope, networkPassphrase);
  } catch (e) {
    return { ledger, index, reason: `Malformed or unsupported envelope: ${e instanceof Error ? e.message : String(e)}` };
  }
  const isFeeBump = 'innerTransaction' in parsed;
  const inner: Transaction = isFeeBump ? (parsed as FeeBumpTransaction).innerTransaction : (parsed as Transaction);
  let innerType: string | undefined;
  if (isFeeBump) {
    try {
      const env = xdr.TransactionEnvelope.fromXDR(envelope, 'base64').feeBump().tx().innerTx();
      innerType = env.switch().name;
    } catch {
      innerType = undefined;
    }
  }
  const memo = memoToString(inner);
  const rawCharged = typeof entry === 'string' ? undefined : entry.feeCharged;
  const charged = rawCharged === undefined ? NaN : Number(rawCharged);
  return {
    ledger,
    index,
    hash: parsed.hash().toString('hex'),
    isFeeBump,
    outerType,
    innerType,
    source: inner.source,
    feePayer: isFeeBump ? (parsed as FeeBumpTransaction).feeSource : undefined,
    feeBid: Number(parsed.fee),
    feeCharged: Number.isFinite(charged) ? charged : null,
    memoType: memo.type,
    memoValue: memo.value,
    operationCount: inner.operations.length,
    operationSources: inner.operations.map((o) => o.source ?? inner.source),
  };
}

export interface DecodedLedger {
  ledger: number;
  txs: DecodedTx[];
  unresolved: Unresolved[];
}

export function decodeLedgers(
  artifacts: LedgerTxArtifact[],
  networkPassphrase: string,
  filter: { ledger?: number } = {},
): DecodedLedger[] {
  return artifacts
    .filter((a) => filter.ledger === undefined || a.ledger === filter.ledger)
    .map((a) => {
      const txs: DecodedTx[] = [];
      const unresolved: Unresolved[] = [];
      a.transactions.forEach((t, i) => {
        const r = decodeArtifactTx(a.ledger, i, t, networkPassphrase);
        if ('hash' in r) txs.push(r);
        else unresolved.push(r);
      });
      return { ledger: a.ledger, txs, unresolved };
    });
}

export function pct(part: number, total: number): number {
  return total ? Math.round((part / total) * 10000) / 100 : 0;
}
