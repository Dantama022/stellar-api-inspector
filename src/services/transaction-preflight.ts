/**
 * Transaction Construction Preflight Validator (ISSUE-401).
 *
 * Inspects a locally constructed transaction envelope before it is signed or
 * submitted and reports construction mistakes that can be detected offline.
 *
 * - Read-only: the supplied XDR is decoded into a fresh SDK object and never
 *   signed, submitted or re-encoded back to the caller.
 * - Conditions that depend on ledger state (sequence numbers, account
 *   existence, balances, trustlines, signer weights) are reported as
 *   `inconclusive` unless network-backed checks are explicitly requested, in
 *   which case only read-only Horizon lookups are performed.
 */

import {
  Asset,
  FeeBumpTransaction,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { resolveNetworkPassphrase } from '../inspectors/decode';

export type PreflightSeverity = 'error' | 'warning' | 'info' | 'inconclusive';

export interface PreflightFinding {
  severity: PreflightSeverity;
  code: string;
  /** Affected component: `envelope`, `fee-bump`, or `operation[<index>]`. */
  component: string;
  operationType?: string;
  message: string;
  suggestion?: string;
}

export interface PreflightOptions {
  xdr: string;
  /** Passphrase or alias (testnet, public, futurenet, standalone). */
  networkPassphrase?: string;
  /** Horizon URL. When set, read-only network checks are performed. */
  horizonUrl?: string;
  fetchFn?: typeof fetch;
  /** Reference time in unix seconds, for time-bound checks. Defaults to now. */
  now?: number;
}

export interface PreflightReport {
  valid: boolean;
  envelopeType: 'transaction' | 'fee_bump' | null;
  hash: string | null;
  sourceAccount: string | null;
  operationCount: number;
  networkChecks: 'performed' | 'skipped';
  findings: PreflightFinding[];
  summary: { errors: number; warnings: number; info: number; inconclusive: number };
}

/** Minimum per-operation fee in stroops (protocol base fee). */
export const MIN_BASE_FEE = 100;
export const MAX_OPERATIONS = 100;

/** Operation types that receive operation-specific checks. */
export const SUPPORTED_OPERATION_TYPES = [
  'payment',
  'createAccount',
  'pathPaymentStrictSend',
  'pathPaymentStrictReceive',
  'changeTrust',
  'manageSellOffer',
  'manageBuyOffer',
  'createPassiveSellOffer',
  'accountMerge',
  'setOptions',
  'manageData',
  'bumpSequence',
  'invokeHostFunction',
] as const;

const SOROBAN_OPERATION_TYPES = new Set([
  'invokeHostFunction',
  'extendFootprintTtl',
  'restoreFootprint',
]);

type Finding = Omit<PreflightFinding, 'component'>;

function isAccountId(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidMed25519PublicKey(value))
  );
}

/** Muxed (M...) accounts resolve to their underlying G... account. */
function baseAccount(value: string): string {
  if (StrKey.isValidMed25519PublicKey(value)) {
    try {
      const raw = StrKey.decodeMed25519PublicKey(value);
      return StrKey.encodeEd25519PublicKey(raw.subarray(0, 32));
    } catch {
      return value;
    }
  }
  return value;
}

function isPositiveAmount(amount: unknown): boolean {
  return typeof amount === 'string' && Number(amount) > 0;
}

function assetLabel(asset: Asset): string {
  return asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`;
}

function checkDestination(
  destination: string,
  source: string,
  findings: Finding[],
  allowSelf = true,
) {
  if (!isAccountId(destination)) {
    findings.push({
      severity: 'error',
      code: 'INVALID_DESTINATION',
      message: `Destination "${destination}" is not a valid G... or M... account ID.`,
    });
    return;
  }
  if (!allowSelf && baseAccount(destination) === baseAccount(source)) {
    findings.push({
      severity: 'error',
      code: 'DESTINATION_IS_SOURCE',
      message: 'Destination resolves to the operation source account.',
      suggestion: 'Use a different destination account.',
    });
  }
}

function checkAmount(name: string, amount: unknown, findings: Finding[]) {
  if (!isPositiveAmount(amount)) {
    findings.push({
      severity: 'error',
      code: 'NON_POSITIVE_AMOUNT',
      message: `${name} must be greater than zero (got ${String(amount)}).`,
    });
  }
}

function checkOperation(op: Operation, source: string): Finding[] {
  const findings: Finding[] = [];
  switch (op.type) {
    case 'payment':
      checkDestination(op.destination, source, findings);
      checkAmount('amount', op.amount, findings);
      if (!op.asset.isNative() && baseAccount(op.destination) !== op.asset.getIssuer()) {
        findings.push({
          severity: 'inconclusive',
          code: 'TRUSTLINE_REQUIRES_LEDGER_STATE',
          message: `Destination trustline for ${assetLabel(op.asset)} cannot be verified offline.`,
        });
      }
      break;
    case 'createAccount':
      checkDestination(op.destination, source, findings, false);
      checkAmount('startingBalance', op.startingBalance, findings);
      if (isPositiveAmount(op.startingBalance) && Number(op.startingBalance) < 1) {
        findings.push({
          severity: 'warning',
          code: 'STARTING_BALANCE_BELOW_RESERVE',
          message: `startingBalance ${op.startingBalance} is below the 1 XLM minimum balance (2 × base reserve on current networks).`,
          suggestion: 'Fund the new account with at least 1 XLM.',
        });
      }
      break;
    case 'pathPaymentStrictSend':
    case 'pathPaymentStrictReceive': {
      checkDestination(op.destination, source, findings);
      if (op.type === 'pathPaymentStrictSend') {
        checkAmount('sendAmount', op.sendAmount, findings);
        checkAmount('destMin', op.destMin, findings);
      } else {
        checkAmount('sendMax', op.sendMax, findings);
        checkAmount('destAmount', op.destAmount, findings);
      }
      findings.push({
        severity: 'inconclusive',
        code: 'PATH_LIQUIDITY_REQUIRES_LEDGER_STATE',
        message: 'Path liquidity and conversion rates cannot be evaluated offline.',
      });
      break;
    }
    case 'changeTrust': {
      const line = op.line;
      if (line instanceof Asset) {
        if (line.isNative()) {
          findings.push({
            severity: 'error',
            code: 'NATIVE_TRUSTLINE',
            message: 'A trustline cannot be created for the native asset.',
          });
        } else if (line.getIssuer() === baseAccount(source)) {
          findings.push({
            severity: 'error',
            code: 'SELF_TRUSTLINE',
            message: `The source account issues ${line.getCode()} and cannot trust its own asset.`,
          });
        }
      }
      if (op.limit !== undefined && Number(op.limit) === 0) {
        findings.push({
          severity: 'info',
          code: 'TRUSTLINE_REMOVAL',
          message: 'limit is 0: this removes the trustline and requires a zero balance.',
        });
      }
      break;
    }
    case 'manageSellOffer':
    case 'manageBuyOffer':
    case 'createPassiveSellOffer': {
      if (op.selling.equals(op.buying)) {
        findings.push({
          severity: 'error',
          code: 'SAME_ASSET_OFFER',
          message: `Offer sells and buys the same asset (${assetLabel(op.selling)}).`,
        });
      }
      const amount = op.type === 'manageBuyOffer' ? op.buyAmount : op.amount;
      const offerId = op.type === 'createPassiveSellOffer' ? '0' : op.offerId;
      if (Number(amount) === 0 && offerId === '0') {
        findings.push({
          severity: 'error',
          code: 'DELETE_WITHOUT_OFFER_ID',
          message: 'Amount 0 deletes an offer, but no offerId is set.',
          suggestion: 'Set offerId to the offer being deleted, or use a positive amount.',
        });
      }
      if (!(Number(op.price) > 0)) {
        findings.push({
          severity: 'error',
          code: 'NON_POSITIVE_PRICE',
          message: `price must be greater than zero (got ${String(op.price)}).`,
        });
      }
      break;
    }
    case 'accountMerge':
      checkDestination(op.destination, source, findings, false);
      break;
    case 'setOptions':
      if (op.masterWeight === 0) {
        findings.push({
          severity: 'warning',
          code: 'MASTER_KEY_DISABLED',
          message: 'masterWeight 0 disables the master key.',
          suggestion: 'Confirm other signers meet the account thresholds to avoid a lockout.',
        });
      }
      if (op.inflationDest !== undefined && !isAccountId(op.inflationDest)) {
        findings.push({
          severity: 'error',
          code: 'INVALID_INFLATION_DEST',
          message: `inflationDest "${op.inflationDest}" is not a valid account ID.`,
        });
      }
      if (
        op.masterWeight !== undefined ||
        op.signer !== undefined ||
        op.highThreshold !== undefined
      ) {
        findings.push({
          severity: 'inconclusive',
          code: 'SIGNER_CHANGES_REQUIRE_LEDGER_STATE',
          message: 'Effect of signer/threshold changes depends on the current account signers.',
        });
      }
      break;
    case 'manageData':
      if (op.value === undefined || op.value === null) {
        findings.push({
          severity: 'info',
          code: 'DATA_ENTRY_REMOVAL',
          message: `No value set: this removes data entry "${op.name}".`,
        });
      }
      break;
    case 'bumpSequence':
      findings.push({
        severity: 'inconclusive',
        code: 'BUMP_TARGET_REQUIRES_LEDGER_STATE',
        message: `bumpTo ${op.bumpTo} is only effective if it exceeds the current account sequence.`,
      });
      break;
    case 'invokeHostFunction':
      findings.push({
        severity: 'inconclusive',
        code: 'SIMULATION_REQUIRED',
        message: 'Host function results, footprint and resource fees require Soroban simulation.',
      });
      break;
    default:
      findings.push({
        severity: 'info',
        code: 'UNSUPPORTED_OPERATION',
        message: `No operation-specific checks for "${op.type}"; only envelope checks were applied.`,
      });
  }
  return findings;
}

function checkTimeBounds(tx: Transaction, now: number): Finding[] {
  const findings: Finding[] = [];
  if (!tx.timeBounds) {
    findings.push({
      severity: 'warning',
      code: 'NO_TIME_BOUNDS',
      message: 'Transaction has no time bounds and never expires.',
      suggestion: 'Set a timeout (e.g. TransactionBuilder.setTimeout(180)).',
    });
    return findings;
  }
  const min = Number(tx.timeBounds.minTime);
  const max = Number(tx.timeBounds.maxTime);
  if (max === 0) {
    findings.push({
      severity: 'warning',
      code: 'NO_MAX_TIME',
      message: 'maxTime is 0, so the transaction never expires.',
      suggestion: 'Set a finite maxTime so a stuck transaction cannot be replayed later.',
    });
  } else if (min > max) {
    findings.push({
      severity: 'error',
      code: 'INVALID_TIME_BOUNDS',
      message: `minTime (${min}) is after maxTime (${max}); the transaction can never be valid.`,
    });
  } else if (max < now) {
    findings.push({
      severity: 'error',
      code: 'EXPIRED_TIME_BOUNDS',
      message: `maxTime (${max}) is in the past; the transaction has expired.`,
      suggestion: 'Rebuild the transaction with a new timeout.',
    });
  }
  return findings;
}

function checkEnvelope(tx: Transaction, now: number): Finding[] {
  const findings: Finding[] = [];
  const opCount = tx.operations.length;
  if (opCount === 0) {
    findings.push({
      severity: 'error',
      code: 'NO_OPERATIONS',
      message: 'Transaction contains no operations.',
    });
  } else if (opCount > MAX_OPERATIONS) {
    findings.push({
      severity: 'error',
      code: 'TOO_MANY_OPERATIONS',
      message: `Transaction has ${opCount} operations; the maximum is ${MAX_OPERATIONS}.`,
    });
  }

  const fee = Number(tx.fee);
  if (opCount > 0 && fee < MIN_BASE_FEE * opCount) {
    findings.push({
      severity: 'error',
      code: 'FEE_BELOW_MINIMUM',
      message: `Fee ${fee} is below the minimum ${MIN_BASE_FEE * opCount} stroops for ${opCount} operation(s).`,
      suggestion: `Set fee to at least ${MIN_BASE_FEE} stroops per operation.`,
    });
  }

  if (BigInt(tx.sequence) <= 0n) {
    findings.push({
      severity: 'error',
      code: 'INVALID_SEQUENCE',
      message: `Sequence number ${tx.sequence} must be positive.`,
    });
  }
  findings.push({
    severity: 'inconclusive',
    code: 'SEQUENCE_REQUIRES_LEDGER_STATE',
    message: `Whether sequence ${tx.sequence} is next for the source account requires ledger state.`,
  });

  findings.push(...checkTimeBounds(tx, now));

  const sorobanOps = tx.operations.filter((op) => SOROBAN_OPERATION_TYPES.has(op.type));
  if (sorobanOps.length > 0) {
    if (opCount > 1) {
      findings.push({
        severity: 'error',
        code: 'SOROBAN_OPERATION_NOT_ALONE',
        message: `Soroban operation ${sorobanOps[0].type} must be the only operation in the transaction.`,
      });
    }
    const ext = tx.toEnvelope().v1().tx().ext();
    if (ext.switch() !== 1) {
      findings.push({
        severity: 'error',
        code: 'MISSING_SOROBAN_DATA',
        message: 'Soroban transaction has no SorobanTransactionData (footprint and resources).',
        suggestion: 'Simulate the transaction and assemble it with the returned footprint.',
      });
    }
  }
  return findings;
}

async function fetchAccount(
  horizonUrl: string,
  accountId: string,
  fetchFn: typeof fetch,
): Promise<{ status: 'found'; sequence: string; balances: any[] } | { status: 'missing' }> {
  const res = await fetchFn(`${horizonUrl.replace(/\/+$/, '')}/accounts/${accountId}`);
  if (res.status === 404) return { status: 'missing' };
  if (!res.ok) throw new Error(`Horizon responded with HTTP ${res.status}`);
  const body = (await res.json()) as { sequence: string; balances?: any[] };
  return { status: 'found', sequence: body.sequence, balances: body.balances ?? [] };
}

async function runNetworkChecks(
  tx: Transaction,
  options: PreflightOptions,
  findings: PreflightFinding[],
): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const horizonUrl = options.horizonUrl as string;
  const resolved = new Map<string, NetworkCheckFinding>();

  // Ledger-state findings are replaced by concrete results where we check them.
  const replace = (code: string, component: string, next: PreflightFinding) => {
    const idx = findings.findIndex((f) => f.code === code && f.component === component);
    if (idx >= 0) findings.splice(idx, 1, next);
    else findings.push(next);
  };

  const lookup = async (accountId: string): Promise<NetworkCheckFinding> => {
    const key = baseAccount(accountId);
    if (!resolved.has(key)) {
      try {
        resolved.set(key, await fetchAccount(horizonUrl, key, fetchFn));
      } catch (err) {
        resolved.set(key, {
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return resolved.get(key) as NetworkCheckFinding;
  };

  const source = await lookup(tx.source);
  if (source.status === 'found') {
    const expected = (BigInt(source.sequence) + 1n).toString();
    replace(
      'SEQUENCE_REQUIRES_LEDGER_STATE',
      'envelope',
      tx.sequence === expected
        ? {
            severity: 'info',
            code: 'SEQUENCE_MATCHES_LEDGER',
            component: 'envelope',
            message: `Sequence ${tx.sequence} is the next sequence for the source account.`,
          }
        : {
            severity: 'error',
            code: 'SEQUENCE_MISMATCH',
            component: 'envelope',
            message: `Sequence ${tx.sequence} does not match the expected next sequence ${expected}.`,
            suggestion: 'Reload the source account and rebuild the transaction.',
          },
    );
  } else {
    findings.push(
      source.status === 'missing'
        ? {
            severity: 'error',
            code: 'SOURCE_ACCOUNT_NOT_FOUND',
            component: 'envelope',
            message: `Source account ${tx.source} does not exist on the network.`,
          }
        : {
            severity: 'inconclusive',
            code: 'NETWORK_CHECK_FAILED',
            component: 'envelope',
            message: `Source account lookup failed: ${source.error}`,
          },
    );
  }

  for (const [index, op] of tx.operations.entries()) {
    if (op.type !== 'payment') continue;
    const component = `operation[${index}]`;
    const dest = await lookup(op.destination);
    if (dest.status === 'missing') {
      findings.push({
        severity: 'error',
        code: 'DESTINATION_NOT_FOUND',
        component,
        operationType: op.type,
        message: `Payment destination ${op.destination} does not exist.`,
        suggestion: 'Use createAccount to create and fund the destination first.',
      });
    } else if (dest.status === 'error') {
      findings.push({
        severity: 'inconclusive',
        code: 'NETWORK_CHECK_FAILED',
        component,
        operationType: op.type,
        message: `Destination lookup failed: ${dest.error}`,
      });
    } else if (!op.asset.isNative()) {
      const hasTrustline = dest.balances.some(
        (b: any) => b.asset_code === op.asset.getCode() && b.asset_issuer === op.asset.getIssuer(),
      );
      const isIssuer = baseAccount(op.destination) === op.asset.getIssuer();
      replace(
        'TRUSTLINE_REQUIRES_LEDGER_STATE',
        component,
        hasTrustline || isIssuer
          ? {
              severity: 'info',
              code: 'TRUSTLINE_PRESENT',
              component,
              operationType: op.type,
              message: `Destination can hold ${assetLabel(op.asset)}.`,
            }
          : {
              severity: 'error',
              code: 'TRUSTLINE_MISSING',
              component,
              operationType: op.type,
              message: `Destination has no trustline for ${assetLabel(op.asset)}.`,
              suggestion: 'The destination must add a trustline before receiving this asset.',
            },
      );
    }
  }
}

type NetworkCheckFinding =
  | { status: 'found'; sequence: string; balances: any[] }
  | { status: 'missing' }
  | { status: 'error'; error: string };

function summarize(findings: PreflightFinding[]): PreflightReport['summary'] {
  return {
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
    inconclusive: findings.filter((f) => f.severity === 'inconclusive').length,
  };
}

/**
 * Run preflight validation against a transaction envelope (base64 XDR).
 * Never throws for invalid input; malformed envelopes produce an error finding.
 */
export async function runTransactionPreflight(options: PreflightOptions): Promise<PreflightReport> {
  const findings: PreflightFinding[] = [];
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const passphrase = resolveNetworkPassphrase(options.networkPassphrase);
  const xdr = (options.xdr ?? '').trim();

  const report: PreflightReport = {
    valid: false,
    envelopeType: null,
    hash: null,
    sourceAccount: null,
    operationCount: 0,
    networkChecks: 'skipped',
    findings,
    summary: summarize(findings),
  };

  if (!xdr) {
    findings.push({
      severity: 'error',
      code: 'EMPTY_INPUT',
      component: 'envelope',
      message: 'No transaction XDR was supplied.',
    });
    report.summary = summarize(findings);
    return report;
  }

  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(xdr, passphrase);
  } catch (err) {
    findings.push({
      severity: 'error',
      code: 'MALFORMED_ENVELOPE',
      component: 'envelope',
      message: `Could not decode transaction envelope: ${err instanceof Error ? err.message : String(err)}`,
      suggestion: 'Supply a base64-encoded TransactionEnvelope (v0, v1 or fee-bump).',
    });
    report.summary = summarize(findings);
    return report;
  }

  let tx: Transaction;
  if (parsed instanceof FeeBumpTransaction) {
    report.envelopeType = 'fee_bump';
    tx = parsed.innerTransaction;
    const minOuter = MIN_BASE_FEE * (tx.operations.length + 1);
    if (Number(parsed.fee) < minOuter) {
      findings.push({
        severity: 'error',
        code: 'FEE_BUMP_FEE_TOO_LOW',
        component: 'fee-bump',
        message: `Fee-bump fee ${parsed.fee} is below the minimum ${minOuter} stroops.`,
      });
    }
    const innerRate = Number(tx.fee) / Math.max(tx.operations.length, 1);
    const outerRate = Number(parsed.fee) / (tx.operations.length + 1);
    if (outerRate < innerRate) {
      findings.push({
        severity: 'error',
        code: 'FEE_BUMP_RATE_NOT_HIGHER',
        component: 'fee-bump',
        message: `Fee-bump rate ${outerRate.toFixed(0)} is below the inner rate ${innerRate.toFixed(0)} stroops/op.`,
      });
    }
  } else {
    report.envelopeType = 'transaction';
    tx = parsed;
  }

  report.hash = parsed.hash().toString('hex');
  report.sourceAccount = tx.source;
  report.operationCount = tx.operations.length;

  for (const f of checkEnvelope(tx, now)) findings.push({ ...f, component: 'envelope' });

  tx.operations.forEach((op, index) => {
    const opSource = op.source ?? tx.source;
    for (const f of checkOperation(op, opSource)) {
      findings.push({ ...f, component: `operation[${index}]`, operationType: op.type });
    }
  });

  if (options.horizonUrl) {
    report.networkChecks = 'performed';
    await runNetworkChecks(tx, options, findings);
  }

  report.summary = summarize(findings);
  report.valid = report.summary.errors === 0;
  return report;
}
