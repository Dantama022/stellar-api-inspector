import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { inspectPreconditions } from '../src/services/valreb-tx-preconditions';

function build(extra: Record<string, unknown> = {}): string {
  const kp = Keypair.random();
  return new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET, ...extra })
    .addOperation(Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: '1' }))
    .build()
    .toEnvelope()
    .toXDR('base64');
}

describe('tx preconditions inspector', () => {
  it('reports PRECOND_NONE', () => {
    const r = inspectPreconditions(build());
    expect(r.preconditionType).toBe('PRECOND_NONE');
  });
  it('reports time bounds and contradictions', () => {
    const r = inspectPreconditions(build({ timebounds: { minTime: 200, maxTime: 100 } }));
    expect(r.preconditionType).toBe('PRECOND_TIME');
    expect(r.findings.some((f) => f.severity === 'error' && f.kind === 'structural')).toBe(true);
  });
  it('reports V2 fields and reference estimates', () => {
    const r = inspectPreconditions(
      build({ timebounds: { minTime: 10, maxTime: 20 }, ledgerbounds: { minLedger: 5, maxLedger: 9 }, minAccountSequence: '3', minAccountSequenceAge: 60, minAccountSequenceLedgerGap: 2 }),
      { timestamp: 30, ledger: 7 },
    );
    expect(r.preconditionType).toBe('PRECOND_V2');
    expect(r.minAccountSequenceLedgerGap).toBe(2);
    expect(r.findings.filter((f) => f.kind === 'reference-dependent')).toHaveLength(2);
  });
  it('rejects malformed XDR', () => {
    expect(() => inspectPreconditions('nope')).toThrow(/Malformed/);
  });
});
