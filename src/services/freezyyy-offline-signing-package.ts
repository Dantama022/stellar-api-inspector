import crypto from 'crypto';
import { FeeBumpTransaction, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { resolveNetworkPassphrase, verifyTransactionSignatures } from './signature-verifier';

export const SIGNING_PACKAGE_FORMAT = 'stellar-offline-signing-package';
export const SIGNING_PACKAGE_VERSION = 1;

export interface SigningPackageBody {
  format: typeof SIGNING_PACKAGE_FORMAT;
  formatVersion: number;
  networkPassphrase: string;
  envelopeType: 'transaction' | 'fee_bump';
  envelopeXdr: string;
  transactionHash: string;
  sourceAccount: string;
  feeSource: string | null;
  fee: string;
  sequence: string | null;
  timeBounds: { minTime: string; maxTime: string } | null;
  operationCount: number;
  requiredSignerCandidates: string[];
  existingSignatureCount: number;
  readyForSubmission: false;
  notes: string[];
}

export interface SigningPackage extends SigningPackageBody {
  checksum: string;
}

export type PackageResult<T> = { ok: true; value: T } | { ok: false; error: string };

function canonical(body: SigningPackageBody): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(body).sort()) sorted[key] = (body as unknown as Record<string, unknown>)[key];
  return JSON.stringify(sorted);
}

export function computePackageChecksum(body: SigningPackageBody): string {
  return crypto.createHash('sha256').update(canonical(body)).digest('hex');
}

function parse(xdrB64: string, passphrase: string): Transaction | FeeBumpTransaction {
  return TransactionBuilder.fromXDR(xdrB64.trim(), passphrase);
}

/** Builds an unsigned-envelope package. Never accepts or emits secret keys. */
export function createSigningPackage(envelopeXdr: string, network?: string): PackageResult<SigningPackage> {
  if (!envelopeXdr || !envelopeXdr.trim()) return { ok: false, error: 'Transaction envelope XDR is required.' };
  if (/^S[A-Z2-7]{55}$/.test(envelopeXdr.trim())) {
    return { ok: false, error: 'Input looks like a secret key; refusing. Provide an envelope XDR only.' };
  }
  const networkPassphrase = resolveNetworkPassphrase(network);
  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = parse(envelopeXdr, networkPassphrase);
  } catch (err) {
    return { ok: false, error: `Malformed transaction envelope XDR: ${err instanceof Error ? err.message : String(err)}` };
  }
  const isFeeBump = tx instanceof FeeBumpTransaction;
  const inner = isFeeBump ? (tx as FeeBumpTransaction).innerTransaction : (tx as Transaction);
  const candidates = new Set<string>([inner.source]);
  for (const op of inner.operations) if (op.source) candidates.add(op.source);
  if (isFeeBump) candidates.add((tx as FeeBumpTransaction).feeSource);
  const body: SigningPackageBody = {
    format: SIGNING_PACKAGE_FORMAT,
    formatVersion: SIGNING_PACKAGE_VERSION,
    networkPassphrase,
    envelopeType: isFeeBump ? 'fee_bump' : 'transaction',
    envelopeXdr: envelopeXdr.trim(),
    transactionHash: tx.hash().toString('hex'),
    sourceAccount: inner.source,
    feeSource: isFeeBump ? (tx as FeeBumpTransaction).feeSource : null,
    fee: String(tx.fee),
    sequence: inner.sequence ?? null,
    timeBounds: inner.timeBounds ? { minTime: String(inner.timeBounds.minTime), maxTime: String(inner.timeBounds.maxTime) } : null,
    operationCount: inner.operations.length,
    requiredSignerCandidates: Array.from(candidates).sort(),
    existingSignatureCount: tx.signatures.length,
    readyForSubmission: false,
    notes: [
      'Signer candidates are derived from source accounts only; actual thresholds require on-chain account data.',
      'This package is not ready for submission until signatures are verified.',
    ],
  };
  return { ok: true, value: { ...body, checksum: computePackageChecksum(body) } };
}

export function validateSigningPackage(pkg: unknown): PackageResult<SigningPackage> {
  if (!pkg || typeof pkg !== 'object') return { ok: false, error: 'Signing package must be a JSON object.' };
  const p = pkg as SigningPackage;
  if (p.format !== SIGNING_PACKAGE_FORMAT) return { ok: false, error: `Unsupported package format: ${String(p.format)}.` };
  if (p.formatVersion !== SIGNING_PACKAGE_VERSION) {
    return { ok: false, error: `Unsupported package version ${String(p.formatVersion)}; supported: ${SIGNING_PACKAGE_VERSION}.` };
  }
  const { checksum, ...body } = p;
  if (computePackageChecksum(body as SigningPackageBody) !== checksum) {
    return { ok: false, error: 'Package checksum mismatch: contents were modified or corrupted.' };
  }
  return { ok: true, value: p };
}

export interface SignedImportReport {
  transactionHash: string;
  hashMatchesPackage: boolean;
  validSignatures: number;
  invalidSignatures: number;
  unknownSignerSignatures: number;
  missingSigners: string[];
  problems: string[];
  verified: boolean;
  submitted: false;
}

/** Verifies a signed envelope against a package. Never submits to the network. */
export function importSignedEnvelope(pkgInput: unknown, signedXdr: string): PackageResult<SignedImportReport> {
  const checked = validateSigningPackage(pkgInput);
  if (!checked.ok) return checked;
  const pkg = checked.value;
  const verification = verifyTransactionSignatures(signedXdr, pkg.networkPassphrase, pkg.requiredSignerCandidates);
  if (verification.result === null) return { ok: false, error: verification.error };
  const res = verification.result;
  const problems: string[] = [];
  const hashMatchesPackage = res.transactionHash === pkg.transactionHash;
  if (!hashMatchesPackage) problems.push('Signed envelope transaction hash does not match the package; it is a different transaction or network.');
  const valid = res.signatures.filter((s) => s.status === 'valid');
  const invalid = res.signatures.filter((s) => s.status === 'invalid');
  const unknown = res.signatures.filter((s) => s.status === 'unknown_signer');
  if (res.signatures.length === 0) problems.push('Signed envelope carries no signatures.');
  if (invalid.length) problems.push(`${invalid.length} invalid signature(s) for this transaction hash.`);
  const signed = new Set(valid.map((s) => s.signerPublicKey));
  const missingSigners = pkg.requiredSignerCandidates.filter((k) => !signed.has(k));
  if (valid.length === 0) problems.push('No valid signatures found.');
  return {
    ok: true,
    value: {
      transactionHash: res.transactionHash,
      hashMatchesPackage,
      validSignatures: valid.length,
      invalidSignatures: invalid.length,
      unknownSignerSignatures: unknown.length,
      missingSigners,
      problems,
      verified: hashMatchesPackage && valid.length > 0 && invalid.length === 0,
      submitted: false,
    },
  };
}

export function formatSigningPackageText(pkg: SigningPackage): string {
  return [
    `Offline signing package v${pkg.formatVersion} (${pkg.envelopeType})`,
    `Network: ${pkg.networkPassphrase}`,
    `Hash: ${pkg.transactionHash}`,
    `Source: ${pkg.sourceAccount}${pkg.feeSource ? ` (fee source ${pkg.feeSource})` : ''}`,
    `Fee: ${pkg.fee} stroops, operations: ${pkg.operationCount}, sequence: ${pkg.sequence ?? 'n/a'}`,
    `Time bounds: ${pkg.timeBounds ? `${pkg.timeBounds.minTime}-${pkg.timeBounds.maxTime}` : 'none'}`,
    `Signer candidates: ${pkg.requiredSignerCandidates.join(', ')}`,
    `Checksum: ${pkg.checksum}`,
    'Status: unsigned, NOT ready for submission.',
  ].join('\n');
}
