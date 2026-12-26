import {
  formatLedgerHashChain,
  inspectLedgerHashChain,
  parseLedgerHeaderInputs,
} from '../src/services/ledger-hash-chain';
import { LEDGER_A, LEDGER_B, header, headerHash, historyEntry } from './ledger-reference-fixtures';

const START = '11'.repeat(32);
const H10 = header(10, START);
const H11 = header(11, headerHash(H10));
const H12 = header(12, headerHash(H11));
const inputs = (...headers: string[]) => headers.map((xdr, i) => ({ reference: `in#${i}`, xdr }));

describe('ledger hash chain inspector', () => {
  it('verifies real consecutive ledgers against hashes reported by Horizon', () => {
    const r = inspectLedgerHashChain(
      parseLedgerHeaderInputs(JSON.stringify([LEDGER_B, LEDGER_A]), 'ledgers.json'),
      LEDGER_A.prev_hash,
    );
    expect(r.status).toBe('verified');
    expect(r.headers.map((h) => h.calculatedHash)).toEqual([LEDGER_A.hash, LEDGER_B.hash]);
    expect(r.headers.every((h) => h.recordedHashMatches)).toBe(true);
    expect(r.startingHash?.status).toBe('verified');
  });

  it('orders headers by sequence and keeps their input references', () => {
    const r = inspectLedgerHashChain(inputs(H12, H10, H11));
    expect(r.status).toBe('verified');
    expect(r.headers.map((h) => h.ledgerSequence)).toEqual([10, 11, 12]);
    expect(r.headers.map((h) => h.inputReference)).toEqual(['in#1', 'in#2', 'in#0']);
    expect(r.summary).toEqual({ verified: 2, mismatched: 0, inconclusive: 0 });
  });

  it('reports an incorrect parent hash as a mismatch', () => {
    const r = inspectLedgerHashChain(inputs(H10, header(11, 'ff'.repeat(32))));
    expect(r.status).toBe('mismatched');
    expect(r.relationships[0].status).toBe('mismatched');
    expect(r.gaps).toEqual([]);
  });

  it('reports missing ledgers as inconclusive, not mismatched', () => {
    const r = inspectLedgerHashChain(inputs(H10, H12));
    expect(r.status).toBe('inconclusive');
    expect(r.gaps).toEqual([{ fromSequence: 11, toSequence: 11, missingCount: 1 }]);
    expect(r.summary).toEqual({ verified: 0, mismatched: 0, inconclusive: 1 });
    expect(r.relationships[0].parentHashes).toEqual([]);
  });

  it('distinguishes identical and conflicting duplicates', () => {
    const identical = inspectLedgerHashChain(inputs(H10, H10, H11));
    expect(identical.duplicates).toEqual([
      { ledgerSequence: 10, kind: 'identical', inputReferences: ['in#0', 'in#1'] },
    ]);
    expect(identical.status).toBe('verified');

    const conflicting = inspectLedgerHashChain(inputs(H10, header(10, START, 200), H11));
    expect(conflicting.duplicates[0].kind).toBe('conflicting');
    expect(conflicting.relationships[0].status).toBe('verified');
    expect(conflicting.relationships[0].parentReferences).toEqual(['in#0']);
    expect(conflicting.status).toBe('inconclusive');
  });

  it('checks the optional starting hash', () => {
    expect(inspectLedgerHashChain(inputs(H10), START).status).toBe('verified');
    expect(inspectLedgerHashChain(inputs(H10), 'ab'.repeat(32)).status).toBe('mismatched');
    expect(inspectLedgerHashChain(inputs(H10)).status).toBe('inconclusive');
    expect(() => inspectLedgerHashChain(inputs(H10), 'xyz')).toThrow(/Expected starting hash/);
  });

  it('flags a recorded hash that differs from the calculated hash', () => {
    const r = inspectLedgerHashChain(inputs(historyEntry('ab'.repeat(32), H10), H11));
    expect(r.headers[0].recordedHashMatches).toBe(false);
    expect(r.relationships[0].status).toBe('verified');
    expect(r.status).toBe('mismatched');
  });

  it('names the input that cannot be decoded', () => {
    expect(() => inspectLedgerHashChain(inputs(H10, 'AAAA'))).toThrow(/in#1 could not be decoded/);
  });

  it('parses text lines, Horizon pages and RPC results', () => {
    expect(parseLedgerHeaderInputs(`${H10}\n\n${H11}\n`, 'f').map((i) => i.reference)).toEqual([
      'f#0',
      'f#1',
    ]);
    const horizon = JSON.stringify({ _embedded: { records: [LEDGER_A] } });
    expect(parseLedgerHeaderInputs(horizon, 'f')[0].recordedHash).toBe(LEDGER_A.hash);
    const rpc = JSON.stringify({ result: { ledgers: [{ headerXdr: H10 }] } });
    expect(parseLedgerHeaderInputs(rpc, 'f')[0].xdr).toBe(H10);
    expect(() => parseLedgerHeaderInputs('{bad', 'f')).toThrow(/invalid JSON/);
    expect(() => parseLedgerHeaderInputs('[]', 'f')).toThrow(/no ledger headers/);
    expect(() => parseLedgerHeaderInputs('[{"sequence":1}]', 'f')).toThrow(/header_xdr/);
  });

  it('is deterministic and does not claim authenticity', () => {
    const first = inspectLedgerHashChain(inputs(H10, H12));
    expect(JSON.stringify(inspectLedgerHashChain(inputs(H10, H12)))).toBe(JSON.stringify(first));
    const text = formatLedgerHashChain(first);
    expect(text).toContain('Status: inconclusive');
    expect(text).toContain('11-11 (1)');
    expect(text).toContain('does not prove network authenticity');
  });
});
