import { DecodedLedger, pct } from './rdj-ledger-tx-core';

export interface AccountActivity {
  account: string;
  transactions: number;
  /** Percent of ledger transactions (denominator: resolved transactions in the ledger). */
  transactionPercent: number;
  /** Operations whose effective source is this account (operation-level, reported separately). */
  operations: number;
  feeBumpFeePayerCount: number;
}
export interface LedgerSourceActivity {
  ledger: number;
  totalTransactions: number;
  totalOperations: number;
  accounts: AccountActivity[];
  unresolved: { index: number; reason: string }[];
}
export interface SourceActivityReport {
  ledgers: LedgerSourceActivity[];
  changes: { account: string; fromLedger: number; toLedger: number; before: number; after: number; delta: number }[];
}

/**
 * Transaction-level counts use the (inner) transaction source; fee-bump fee payers are reported only in
 * feeBumpFeePayerCount and never counted as a source. Operation counts are separate.
 */
export function analyzeSourceActivity(
  ledgers: DecodedLedger[],
  opts: { top?: number; account?: string } = {},
): SourceActivityReport {
  const reports: LedgerSourceActivity[] = ledgers.map((l) => {
    const m = new Map<string, AccountActivity>();
    const get = (acct: string) => {
      let s = m.get(acct);
      if (!s) { s = { account: acct, transactions: 0, transactionPercent: 0, operations: 0, feeBumpFeePayerCount: 0 }; m.set(acct, s); }
      return s;
    };
    let ops = 0;
    for (const t of l.txs) {
      get(t.source).transactions++;
      if (t.feePayer) get(t.feePayer).feeBumpFeePayerCount++;
      for (const o of t.operationSources) { get(o).operations++; ops++; }
    }
    let accounts = [...m.values()].map((s) => ({ ...s, transactionPercent: pct(s.transactions, l.txs.length) }));
    if (opts.account) accounts = accounts.filter((s) => s.account === opts.account);
    accounts.sort((a, b) => b.transactions - a.transactions || b.operations - a.operations || a.account.localeCompare(b.account));
    if (opts.top !== undefined) accounts = accounts.slice(0, opts.top);
    return { ledger: l.ledger, totalTransactions: l.txs.length, totalOperations: ops, accounts, unresolved: l.unresolved.map((u) => ({ index: u.index, reason: u.reason })) };
  });
  const changes: SourceActivityReport['changes'] = [];
  for (let i = 1; i < reports.length; i++) {
    const prev = new Map(reports[i - 1].accounts.map((a) => [a.account, a.transactions]));
    const cur = new Map(reports[i].accounts.map((a) => [a.account, a.transactions]));
    for (const acct of [...new Set([...prev.keys(), ...cur.keys()])].sort()) {
      const before = prev.get(acct) ?? 0;
      const after = cur.get(acct) ?? 0;
      if (before !== after) changes.push({ account: acct, fromLedger: reports[i - 1].ledger, toLedger: reports[i].ledger, before, after, delta: after - before });
    }
  }
  return { ledgers: reports, changes };
}

export function formatSourceActivity(r: SourceActivityReport): string {
  const out = ['Transaction source account activity'];
  for (const l of r.ledgers) {
    out.push(`Ledger ${l.ledger}: ${l.totalTransactions} tx, ${l.totalOperations} ops`);
    for (const a of l.accounts) out.push(`  ${a.account}: ${a.transactions} tx (${a.transactionPercent}%), ${a.operations} ops, fee-payer for ${a.feeBumpFeePayerCount}`);
    for (const u of l.unresolved) out.push(`  unresolved #${u.index}: ${u.reason}`);
  }
  for (const c of r.changes) out.push(`Change ${c.account} ledger ${c.fromLedger}->${c.toLedger}: ${c.before} -> ${c.after} (${c.delta >= 0 ? '+' : ''}${c.delta})`);
  return out.join('\n');
}
