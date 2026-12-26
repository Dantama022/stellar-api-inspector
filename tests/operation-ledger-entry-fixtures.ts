import {
  Account,
  Keypair,
  MuxedAccount,
  Networks,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';

export const SOURCE = Keypair.random().publicKey();
export const OTHER = Keypair.random().publicKey();
export const SPONSOR = Keypair.random().publicKey();

export function buildTransaction(
  operations: xdr.Operation[],
  options: { source?: Account | MuxedAccount; sorobanData?: xdr.SorobanTransactionData } = {},
) {
  const builder = new TransactionBuilder(options.source ?? new Account(SOURCE, '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  }).setTimeout(0);
  operations.forEach((operation) => builder.addOperation(operation));
  if (options.sorobanData) builder.setSorobanData(options.sorobanData);
  return builder.build();
}

export const envelopeOf = (...args: Parameters<typeof buildTransaction>): string =>
  buildTransaction(...args)
    .toEnvelope()
    .toXDR('base64');

/** A V0 envelope is the V1 envelope (with time bounds) minus its leading envelope type. */
export const toV0Envelope = (envelope: string): string =>
  Buffer.from(envelope, 'base64').subarray(4).toString('base64');

export function int32(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeInt32BE(value, i * 4));
  return bytes;
}

/** Replaces one occurrence of a byte sequence in base64 XDR. */
export function patch(base64: string, from: Buffer, to: Buffer): string {
  const bytes = Buffer.from(base64, 'base64');
  const at = bytes.indexOf(from);
  if (at < 0 || from.length !== to.length) throw new Error('patch target not found');
  to.copy(bytes, at);
  return bytes.toString('base64');
}
