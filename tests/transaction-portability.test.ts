import {
  Asset,
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { assessTransactionPortability } from '../src/services/transaction-portability';

function signedEnvelope(maxTime = '2000'): { xdr: string; signer: Keypair } {
  const signer = Keypair.random();
  const transaction = new TransactionBuilder(new Account(signer.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
    timebounds: { minTime: '0', maxTime },
  })
    .addOperation(
      Operation.payment({
        destination: Keypair.random().publicKey(),
        asset: Asset.native(),
        amount: '1',
      }),
    )
    .build();
  transaction.sign(signer);
  return { xdr: transaction.toXDR(), signer };
}

describe('transaction portability assessment', () => {
  it('identifies changed network hashes and preserves the source signature assessment', () => {
    const { xdr, signer } = signedEnvelope();
    const report = assessTransactionPortability({
      envelopeXdr: xdr,
      sourcePassphrase: Networks.TESTNET,
      targetPassphrase: Networks.PUBLIC,
      knownSigners: [signer.publicKey()],
      targetAccountSequence: '0',
      nowUnixSeconds: 1000,
    });

    expect(report.status).toBe('requires_reconstruction');
    expect(report.sourceTransactionHash).not.toBe(report.targetTransactionHash);
    expect(report.signatureAssessment.sourceValid).toBe(1);
    expect(report.signatureAssessment.targetInvalid).toBe(1);
  });

  it('reports target time-bound failures and missing account context', () => {
    const { xdr } = signedEnvelope('100');
    const report = assessTransactionPortability({
      envelopeXdr: xdr,
      sourcePassphrase: Networks.TESTNET,
      targetPassphrase: Networks.TESTNET,
      nowUnixSeconds: 101,
    });
    expect(report.timeBounds.status).toBe('expired');
    expect(report.sequence.status).toBe('inconclusive');
    expect(report.status).toBe('incompatible');
  });
});
