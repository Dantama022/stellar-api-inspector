import { FeeBumpTransaction, Transaction, TransactionBuilder, hash } from '@stellar/stellar-sdk';

export interface PreimageSection {
  scope: 'transaction' | 'fee-bump-outer' | 'fee-bump-inner';
  hashHex: string;
  preimageHex: string;
  preimageLength: number;
  breakdown: { networkIdHex: string; envelopeType: string; taggedTransactionHex: string };
}

export interface AuthPreimageReport {
  envelopeType: 'transaction' | 'fee-bump';
  networkPassphrase: string;
  networkIdHex: string;
  sections: PreimageSection[];
}

function section(scope: PreimageSection['scope'], tx: Transaction | FeeBumpTransaction, passphrase: string, type: string): PreimageSection {
  const base = tx.signatureBase();
  return {
    scope,
    hashHex: tx.hash().toString('hex'),
    preimageHex: base.toString('hex'),
    preimageLength: base.length,
    breakdown: {
      networkIdHex: hash(Buffer.from(passphrase)).toString('hex'),
      envelopeType: type,
      taggedTransactionHex: base.subarray(36).toString('hex'),
    },
  };
}

export function inspectAuthPreimage(envelopeXdr: string, networkPassphrase: string): AuthPreimageReport {
  if (!networkPassphrase) throw new Error('A network passphrase is required (use --network-passphrase).');
  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase);
  } catch (e) {
    throw new Error(`Malformed or unsupported transaction envelope XDR: ${e instanceof Error ? e.message : String(e)}`);
  }
  const networkIdHex = hash(Buffer.from(networkPassphrase)).toString('hex');
  if ('innerTransaction' in parsed) {
    return {
      envelopeType: 'fee-bump',
      networkPassphrase,
      networkIdHex,
      sections: [
        section('fee-bump-outer', parsed, networkPassphrase, 'ENVELOPE_TYPE_TX_FEE_BUMP'),
        section('fee-bump-inner', parsed.innerTransaction, networkPassphrase, 'ENVELOPE_TYPE_TX'),
      ],
    };
  }
  return { envelopeType: 'transaction', networkPassphrase, networkIdHex, sections: [section('transaction', parsed, networkPassphrase, 'ENVELOPE_TYPE_TX')] };
}

export function formatAuthPreimage(r: AuthPreimageReport): string {
  const lines = [`Envelope type: ${r.envelopeType}`, `Network passphrase: ${r.networkPassphrase}`, `Network ID (sha256): ${r.networkIdHex}`];
  for (const s of r.sections) {
    lines.push(`\n[${s.scope}]`, `  hash: ${s.hashHex}`, `  preimage (${s.preimageLength} bytes): ${s.preimageHex}`, `  composition: networkId(32) || envelopeType(4, ${s.breakdown.envelopeType}) || transaction XDR`);
  }
  lines.push('\nSignatures cover this hash; fee-bump outer signatures do not cover inner signatures. Read-only: nothing is signed.');
  return lines.join('\n');
}
