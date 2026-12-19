import { FeeBumpTransaction, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';

export interface LedgerArtifact {
  ledger: number;
  /** base64 transaction envelope XDR strings */
  transactions: string[];
}

export interface SourceStats {
  account: string;
  operations: number;
  explicitOperations: number;
  inheritedOperations: number;
  transactions: number;
  percentage: number;
}

export interface LedgerSourceReport {
  ledger: number;
  totalOperations: number;
  totalTransactions: number;
  sources: SourceStats[];
}

export interface SourceDistributionReport {
  ledgers: LedgerSourceReport[];
  combined: LedgerSourceReport;
  unresolved: { ledger: number; index: number; reason: string }[];
}

function parseArtifact(raw: unknown): LedgerArtifact {
  const a = raw as Partial<LedgerArtifact>;
  if (!a || typeof a.ledger !== 'number' || !Array.isArray(a.transactions)) {
    throw new Error('Invalid ledger artifact: expected {"ledger": number, "transactions": [envelopeXdr, ...]}.');
  }
  return a as LedgerArtifact;
}

export function parseLedgerArtifacts(json: string): LedgerArtifact[] {
  const raw = JSON.parse(json);
  return (Array.isArray(raw) ? raw : [raw]).map(parseArtifact);
}

interface Acc { stats: Map<string, SourceStats & { txSet: Set<string> }>; ops: number; txs: number }

function bump(acc: Acc, key: string, account: string, explicit: boolean): void {
  let s = acc.stats.get(account);
  if (!s) {
    s = { account, operations: 0, explicitOperations: 0, inheritedOperations: 0, transactions: 0, percentage: 0, txSet: new Set() };
    acc.stats.set(account, s);
  }
  s.operations += 1;
  if (explicit) s.explicitOperations += 1;
  else s.inheritedOperations += 1;
  s.txSet.add(key);
  acc.ops += 1;
}

function finish(ledger: number, acc: Acc): LedgerSourceReport {
  const sources = [...acc.stats.values()]
    .map(({ txSet, ...s }) => ({ ...s, transactions: txSet.size, percentage: acc.ops ? Math.round((s.operations / acc.ops) * 10000) / 100 : 0 }))
    .sort((a, b) => b.operations - a.operations || a.account.localeCompare(b.account));
  return { ledger, totalOperations: acc.ops, totalTransactions: acc.txs, sources };
}

export function analyzeOperationSources(
  artifacts: LedgerArtifact[],
  networkPassphrase: string,
  filter: { account?: string; ledger?: number } = {},
): SourceDistributionReport {
  const combined: Acc = { stats: new Map(), ops: 0, txs: 0 };
  const unresolved: SourceDistributionReport['unresolved'] = [];
  const ledgers: LedgerSourceReport[] = [];
  for (const art of artifacts) {
    if (filter.ledger !== undefined && art.ledger !== filter.ledger) continue;
    const acc: Acc = { stats: new Map(), ops: 0, txs: 0 };
    art.transactions.forEach((x, index) => {
      let parsed: Transaction | FeeBumpTransaction;
      try {
        parsed = TransactionBuilder.fromXDR(x, networkPassphrase);
      } catch (e) {
        unresolved.push({ ledger: art.ledger, index, reason: `Malformed envelope: ${e instanceof Error ? e.message : String(e)}` });
        return;
      }
      // Fee-bump fee payer is intentionally ignored; only the inner tx defines op sources.
      const tx = 'innerTransaction' in parsed ? parsed.innerTransaction : parsed;
      acc.txs += 1;
      combined.txs += 1;
      const key = `${art.ledger}:${index}`;
      tx.operations.forEach((op, i) => {
        const explicit = !!op.source;
        const account = op.source ?? tx.source;
        if (!account) {
          unresolved.push({ ledger: art.ledger, index, reason: `Operation ${i} has no resolvable source account` });
          return;
        }
        if (filter.account && account !== filter.account) return;
        bump(acc, key, account, explicit);
        bump(combined, key, account, explicit);
      });
    });
    ledgers.push(finish(art.ledger, acc));
  }
  return { ledgers, combined: finish(0, combined), unresolved };
}

export function formatOperationSources(r: SourceDistributionReport): string {
  const lines: string[] = [];
  const render = (title: string, l: LedgerSourceReport) => {
    lines.push(`${title}: ${l.totalOperations} operations in ${l.totalTransactions} transactions`);
    for (const s of l.sources) lines.push(`  ${s.account}  ops=${s.operations} (${s.percentage}%) txs=${s.transactions} explicit=${s.explicitOperations} inherited=${s.inheritedOperations}`);
  };
  for (const l of r.ledgers) render(`Ledger ${l.ledger}`, l);
  if (r.ledgers.length > 1) render('All ledgers', r.combined);
  if (r.unresolved.length) {
    lines.push('Unresolved:');
    for (const u of r.unresolved) lines.push(`  ledger ${u.ledger} tx#${u.index}: ${u.reason}`);
  }
  return lines.join('\n');
}
