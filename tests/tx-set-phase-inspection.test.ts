import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { formatTxSetPhaseReport, inspectTransactionSetPhases } from '../src/services/tx-set-phase-inspection';

function signedTx(): Transaction {
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(0)
    .build();
  tx.sign(kp);
  return tx;
}

function envelope(): xdr.TransactionEnvelope {
  return signedTx().toEnvelope();
}

// Independently decodes the SDK structure and counts envelopes per phase/component.
function sdkPhaseCounts(buf: Buffer): number[][] {
  const set = xdr.GeneralizedTransactionSet.fromXDR(buf).v1();
  return set
    .phases()
    .map((phase) => phase.v0Components().map((comp) => comp.txsMaybeDiscountedFee().txs().length));
}

describe('inspectTransactionSetPhases', () => {
  const prev = Buffer.alloc(32, 9);
  const e1 = envelope();
  const e2 = envelope();
  const inner = signedTx();
  const bumpEnv = TransactionBuilder.buildFeeBumpTransaction(
    Keypair.random(),
    '500',
    inner,
    Networks.TESTNET,
  ).toEnvelope();

  // Phase 0 (classic): two components, the first discounted, holding 3 txs total.
  // Phase 1 (soroban): explicitly empty but permitted by the schema.
  const generalized = xdr.GeneralizedTransactionSet.v1(
    new xdr.TransactionSetV1({
      previousLedgerHash: prev,
      phases: [
        xdr.TransactionPhase.v0Components([
          xdr.TxSetComponent.txsMaybeDiscountedFee({ baseFee: 100, txes: [e1, e2] } as never),
          xdr.TxSetComponent.txsMaybeDiscountedFee({ baseFee: null, txes: [bumpEnv] } as never),
        ]),
        xdr.TransactionPhase.v0Components([]),
      ],
    } as never),
  );
  const genBuf = generalized.toXDR();

  const legacy = new xdr.TransactionSet({ previousLedgerHash: prev, txes: [e1, bumpEnv] });
  const legacyBuf = legacy.toXDR();

  it('identifies generalized format and enumerates phases with components', () => {
    const r = inspectTransactionSetPhases(genBuf.toString('base64'));
    expect(r.format).toBe('generalized');
    expect(r.version).toBe(1);
    expect(r.previousLedgerHash).toBe(prev.toString('hex'));
    expect(r.phaseCount).toBe(2);
    expect(r.phases[0].label).toBe('classic');
    expect(r.phases[1].label).toBe('soroban');
    expect(r.phases[0].components.map((c) => c.discountedBaseFee)).toEqual(['100', null]);
    expect(r.issues).toEqual([]);
  });

  it('keeps transaction membership and per-phase indexes in encoded order', () => {
    const r = inspectTransactionSetPhases(genBuf.toString('base64'));
    const phase0 = r.phases[0];
    expect(phase0.transactionCount).toBe(3);
    expect(phase0.components[0].transactions.map((t) => [t.index, t.componentIndex])).toEqual([
      [0, 0],
      [1, 0],
    ]);
    expect(phase0.components[1].transactions[0]).toMatchObject({
      index: 2,
      componentIndex: 1,
      envelopeType: 'envelopeTypeTxFeeBump',
    });
    expect(phase0.components[1].transactions[0].innerSourceAccount).not.toBeNull();
  });

  it('matches transaction counts against an independent SDK traversal', () => {
    const r = inspectTransactionSetPhases(genBuf.toString('base64'));
    const expected = sdkPhaseCounts(genBuf);
    expect(r.phases.map((p) => p.components.map((c) => c.transactionCount))).toEqual(expected);
    expect(r.transactionCount).toBe(expected.flat().reduce((a, b) => a + b, 0));
  });

  it('reports permitted empty phases explicitly', () => {
    const r = inspectTransactionSetPhases(genBuf.toString('base64'));
    expect(r.phases[1]).toMatchObject({ empty: true, transactionCount: 0, components: [] });
    expect(r.phases[0].empty).toBe(false);
    expect(formatTxSetPhaseReport(r)).toContain('Phase 1 [soroban]: 0 transaction(s) (empty)');
  });

  it('keeps phase hierarchy and transaction indexes in JSON output', () => {
    const r = inspectTransactionSetPhases(genBuf.toString('base64'));
    const parsed = JSON.parse(JSON.stringify({ ok: true, data: r })).data;
    expect(parsed.phases.map((p: { index: number }) => p.index)).toEqual([0, 1]);
    expect(parsed.phases[0].components[1].transactions[0].index).toBe(2);
    expect(parsed.phases[1].components).toEqual([]);
    expect(parsed.issues).toEqual([]);
  });

  it('presents legacy sets as one implicit phase with all transactions', () => {
    const r = inspectTransactionSetPhases(legacyBuf.toString('base64'));
    expect(r.format).toBe('legacy');
    expect(r.version).toBe(0);
    expect(r.phaseCount).toBe(1);
    expect(r.transactionCount).toBe(2);
    expect(r.phases[0]).toMatchObject({ label: 'legacy', empty: false, transactionCount: 2 });
    expect(r.phases[0].components[0].transactions.map((t) => t.index)).toEqual([0, 1]);
    expect(r.issues).toEqual([]);
  });

  it('handles an empty legacy set', () => {
    const empty = new xdr.TransactionSet({ previousLedgerHash: prev, txes: [] }).toXDR('base64');
    const r = inspectTransactionSetPhases(empty);
    expect(r.transactionCount).toBe(0);
    expect(r.phases[0].empty).toBe(true);
  });

  it('flags unsupported phase variants instead of silently skipping them', () => {
    const real = xdr.GeneralizedTransactionSet.fromXDR(genBuf);
    const fake = {
      toXDR: () => genBuf,
      v1: () => ({
        previousLedgerHash: () => prev,
        phases: () => [{ switch: () => 7 }, ...real.v1().phases()],
      }),
    };
    const spy = jest.spyOn(xdr.GeneralizedTransactionSet, 'fromXDR').mockReturnValueOnce(fake as never);
    try {
      const r = inspectTransactionSetPhases(genBuf.toString('base64'));
      expect(r.phases[0]).toMatchObject({ supported: false, transactionCount: null, discriminant: 7 });
      expect(r.issues).toHaveLength(1);
      expect(r.issues[0]).toContain('unsupported transaction phase type 7');
      expect(formatTxSetPhaseReport(r)).toContain('unsupported phase type 7');
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects empty, invalid base64 input', () => {
    expect(() => inspectTransactionSetPhases('')).toThrow('empty');
    expect(() => inspectTransactionSetPhases('***')).toThrow('base64');
  });

  it('rejects truncated, trailing-byte and malformed XDR with a diagnostic', () => {
    const truncated = genBuf.subarray(0, 40).toString('base64');
    expect(() => inspectTransactionSetPhases(truncated)).toThrow('Unable to decode TransactionSet XDR');
    const trailing = Buffer.concat([legacyBuf, Buffer.from([0, 0, 0, 0])]).toString('base64');
    expect(() => inspectTransactionSetPhases(trailing)).toThrow('Unable to decode TransactionSet XDR');
    const garbage = Buffer.alloc(64, 0xff).toString('base64');
    expect(() => inspectTransactionSetPhases(garbage)).toThrow('Unable to decode TransactionSet XDR');
  });
});
