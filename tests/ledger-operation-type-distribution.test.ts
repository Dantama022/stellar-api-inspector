import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  Keypair,
  TransactionBuilder,
  Networks,
  Operation,
  Asset,
  Account,
  Transaction,
  xdr,
} from '@stellar/stellar-sdk';

import {
  analyzeOperationTypeDistribution,
  formatOperationTypeDistributionReport,
  formatOperationTypeDistributionJson,
  OperationTypeDistributionReport,
  OperationTypeDistributionOptions,
} from '../src/ledger-operation-type-distribution';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

const NETWORK_PASSPHRASE = Networks.TESTNET;

function makeKeypair(): Keypair {
  return Keypair.random();
}

function makeAccount(kp: Keypair, sequence = '1'): Account {
  return new Account(kp.publicKey(), sequence);
}

interface BuiltTx {
  tx: Transaction;
  envelopeXdr: string;
  hash: string;
}

function buildTransaction(
  source: Keypair,
  operations: xdr.Operation[],
  sequence = '1',
): BuiltTx {
  const account = makeAccount(source, sequence);
  const builder = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  for (const op of operations) {
    builder.addOperation(op);
  }
  const tx = builder.setTimeout(0).build();
  return {
    tx,
    envelopeXdr: tx.toEnvelope().toXDR('base64'),
    hash: tx.hash().toString('hex'),
  };
}

function paymentOp(destination: Keypair, amount = '10'): xdr.Operation {
  return Operation.payment({
    destination: destination.publicKey(),
    asset: Asset.native(),
    amount,
  });
}

function createAccountOp(destination: Keypair, startingBalance = '100'): xdr.Operation {
  return Operation.createAccount({
    destination: destination.publicKey(),
    startingBalance,
  });
}

function manageDataOp(name: string, value: string): xdr.Operation {
  return Operation.manageData({ name, value });
}

function bumpSequenceOp(bumpTo: string): xdr.Operation {
  return Operation.bumpSequence({ bumpTo });
}

function setOptionsOp(): xdr.Operation {
  return Operation.setOptions({ masterWeight: 1 });
}

function changeTrustOp(asset: Asset, limit = '1000'): xdr.Operation {
  return Operation.changeTrust({ asset, limit });
}

function accountMergeOp(destination: Keypair): xdr.Operation {
  return Operation.accountMerge({ destination: destination.publicKey() });
}

function pathPaymentOp(
  destination: Keypair,
  sendAsset: Asset,
  sendMax: string,
  destAsset: Asset,
  destAmount: string,
): xdr.Operation {
  return Operation.pathPaymentStrictReceive({
    sendAsset,
    sendMax,
    destination: destination.publicKey(),
    destAsset,
    destAmount,
  });
}

// ---------------------------------------------------------------------------
// Artifact writing helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-type-dist-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

interface LedgerArtifactInput {
  sequence: number;
  transactions: string[]; // base64 envelope XDR
}

function writeLedgerArtifact(
  dir: string,
  sequence: number,
  envelopes: string[],
  fileName?: string,
): string {
  const file = path.join(dir, fileName ?? `ledger-${sequence}.json`);
  const payload = {
    sequence,
    transactions: envelopes.map((env) => ({ envelopeXdr: env })),
  };
  fs.writeFileSync(file, JSON.stringify(payload), 'utf8');
  return file;
}

function writeRawLedgerArtifact(
  dir: string,
  sequence: number,
  transactions: unknown[],
  fileName?: string,
): string {
  const file = path.join(dir, fileName ?? `ledger-${sequence}.json`);
  fs.writeFileSync(file, JSON.stringify({ sequence, transactions }), 'utf8');
  return file;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ledger-operation-type-distribution', () => {
  describe('decoding operation types from transaction envelopes', () => {
    it('decodes a single-operation transaction envelope', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst)]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      expect(report.totalOperations).toBe(1);
      expect(report.totalTransactions).toBe(1);
      expect(report.operationTypes).toHaveLength(1);
      expect(report.operationTypes[0].operationType).toBe('payment');
      expect(report.operationTypes[0].operationCount).toBe(1);
      expect(report.operationTypes[0].transactionCount).toBe(1);
      expect(report.operationTypes[0].percentage).toBeCloseTo(100, 6);
    });

    it('decodes a multi-operation transaction envelope', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [
        paymentOp(dst),
        manageDataOp('k', 'v'),
        bumpSequenceOp('100'),
      ]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      expect(report.totalOperations).toBe(3);
      expect(report.totalTransactions).toBe(1);
      const types = report.operationTypes.map((t) => t.operationType).sort();
      expect(types).toEqual(['bumpSequence', 'manageData', 'payment']);
      for (const entry of report.operationTypes) {
        expect(entry.operationCount).toBe(1);
        expect(entry.transactionCount).toBe(1);
      }
    });

    it('decodes all supported operation types used in fixtures', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const issuer = makeKeypair();
      const asset = new Asset('TST', issuer.publicKey());

      const built = buildTransaction(src, [
        createAccountOp(dst),
        paymentOp(dst),
        pathPaymentOp(dst, Asset.native(), '100', Asset.native(), '50'),
        manageDataOp('a', 'b'),
        changeTrustOp(asset),
        setOptionsOp(),
        bumpSequenceOp('5'),
        accountMergeOp(dst),
      ]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      expect(report.totalOperations).toBe(8);
      const types = report.operationTypes.map((t) => t.operationType).sort();
      expect(types).toEqual(
        [
          'accountMerge',
          'bumpSequence',
          'changeTrust',
          'createAccount',
          'manageData',
          'pathPaymentStrictReceive',
          'payment',
          'setOptions',
        ].sort(),
      );
    });
  });

  describe('aggregation of counts and percentages', () => {
    it('counts repeated operation types within a transaction', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [
        paymentOp(dst, '1'),
        paymentOp(dst, '2'),
        paymentOp(dst, '3'),
      ]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      expect(report.totalOperations).toBe(3);
      expect(report.totalTransactions).toBe(1);
      const payment = report.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.operationCount).toBe(3);
      // Distinct transactions containing payment: 1, not 3
      expect(payment.transactionCount).toBe(1);
      expect(payment.percentage).toBeCloseTo(100, 6);
    });

    it('distinguishes operation counts from transaction counts', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx1 = buildTransaction(src, [paymentOp(dst), paymentOp(dst)], '1');
      const tx2 = buildTransaction(src, [paymentOp(dst)], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 1, transactions: [tx1.envelopeXdr, tx2.envelopeXdr] },
        ],
      });

      expect(report.totalOperations).toBe(3);
      expect(report.totalTransactions).toBe(2);
      const payment = report.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.operationCount).toBe(3);
      expect(payment.transactionCount).toBe(2);
    });

    it('calculates percentage shares for mixed operation populations', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      // 2 payments, 1 manageData, 1 bumpSequence => total 4
      const tx = buildTransaction(src, [
        paymentOp(dst),
        paymentOp(dst),
        manageDataOp('x', 'y'),
        bumpSequenceOp('10'),
      ]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [tx.envelopeXdr] }],
      });

      expect(report.totalOperations).toBe(4);
      const byType = new Map(report.operationTypes.map((t) => [t.operationType, t]));
      expect(byType.get('payment')!.operationCount).toBe(2);
      expect(byType.get('payment')!.percentage).toBeCloseTo(50, 6);
      expect(byType.get('manageData')!.percentage).toBeCloseTo(25, 6);
      expect(byType.get('bumpSequence')!.percentage).toBeCloseTo(25, 6);

      const sum = report.operationTypes.reduce((acc, t) => acc + t.percentage, 0);
      expect(sum).toBeCloseTo(100, 6);
    });

    it('sorts operation types deterministically by count then name', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx = buildTransaction(src, [
        manageDataOp('a', 'b'),
        paymentOp(dst),
        paymentOp(dst),
        bumpSequenceOp('3'),
      ]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [tx.envelopeXdr] }],
      });

      expect(report.operationTypes.map((t) => t.operationType)).toEqual([
        'payment',
        'bumpSequence',
        'manageData',
      ]);
    });
  });

  describe('grouping by ledger sequence', () => {
    it('groups operation statistics per ledger sequence', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx1 = buildTransaction(src, [paymentOp(dst)], '1');
      const tx2 = buildTransaction(src, [manageDataOp('k', 'v')], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 10, transactions: [tx1.envelopeXdr] },
          { sequence: 11, transactions: [tx2.envelopeXdr] },
        ],
      });

      expect(report.byLedger).toBeDefined();
      const ledgers = report.byLedger!.map((l) => l.sequence).sort((a, b) => a - b);
      expect(ledgers).toEqual([10, 11]);

      const ledger10 = report.byLedger!.find((l) => l.sequence === 10)!;
      expect(ledger10.totalOperations).toBe(1);
      expect(ledger10.operationTypes[0].operationType).toBe('payment');

      const ledger11 = report.byLedger!.find((l) => l.sequence === 11)!;
      expect(ledger11.totalOperations).toBe(1);
      expect(ledger11.operationTypes[0].operationType).toBe('manageData');
    });

    it('aggregates multiple artifacts with the same sequence', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx1 = buildTransaction(src, [paymentOp(dst)], '1');
      const tx2 = buildTransaction(src, [paymentOp(dst)], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 5, transactions: [tx1.envelopeXdr] },
          { sequence: 5, transactions: [tx2.envelopeXdr] },
        ],
      });

      expect(report.totalOperations).toBe(2);
      expect(report.totalTransactions).toBe(2);
      const ledger5 = report.byLedger!.find((l) => l.sequence === 5)!;
      expect(ledger5.totalOperations).toBe(2);
      expect(ledger5.totalTransactions).toBe(2);
    });
  });

  describe('comparison across multiple ledger artifacts', () => {
    it('produces consistent aggregation across ledgers', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const txA = buildTransaction(src, [paymentOp(dst), paymentOp(dst)], '1');
      const txB = buildTransaction(src, [paymentOp(dst), manageDataOp('a', 'b')], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 100, transactions: [txA.envelopeXdr] },
          { sequence: 101, transactions: [txB.envelopeXdr] },
        ],
      });

      expect(report.totalOperations).toBe(4);
      expect(report.totalTransactions).toBe(2);

      const payment = report.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.operationCount).toBe(3);
      expect(payment.transactionCount).toBe(2);
      expect(payment.percentage).toBeCloseTo(75, 6);

      const manageData = report.operationTypes.find((t) => t.operationType === 'manageData')!;
      expect(manageData.operationCount).toBe(1);
      expect(manageData.transactionCount).toBe(1);
      expect(manageData.percentage).toBeCloseTo(25, 6);
    });

    it('supports comparison mode across ledgers', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const txA = buildTransaction(src, [paymentOp(dst)], '1');
      const txB = buildTransaction(src, [manageDataOp('a', 'b')], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 200, transactions: [txA.envelopeXdr] },
          { sequence: 201, transactions: [txB.envelopeXdr] },
        ],
        compare: true,
      });

      expect(report.comparison).toBeDefined();
      expect(report.comparison!.length).toBe(2);
      const seqs = report.comparison!.map((c) => c.sequence).sort((a, b) => a - b);
      expect(seqs).toEqual([200, 201]);
    });
  });

  describe('filtering', () => {
    it('filters by operation type', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx = buildTransaction(src, [
        paymentOp(dst),
        manageDataOp('a', 'b'),
        paymentOp(dst),
      ]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [tx.envelopeXdr] }],
        operationTypes: ['payment'],
      });

      expect(report.operationTypes).toHaveLength(1);
      expect(report.operationTypes[0].operationType).toBe('payment');
      expect(report.operationTypes[0].operationCount).toBe(2);
    });

    it('filters by ledger sequence', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx1 = buildTransaction(src, [paymentOp(dst)], '1');
      const tx2 = buildTransaction(src, [manageDataOp('a', 'b')], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 300, transactions: [tx1.envelopeXdr] },
          { sequence: 301, transactions: [tx2.envelopeXdr] },
        ],
        ledgerSequences: [301],
      });

      expect(report.totalOperations).toBe(1);
      expect(report.operationTypes).toHaveLength(1);
      expect(report.operationTypes[0].operationType).toBe('manageData');
    });

    it('applies both operation type and ledger sequence filters together', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx1 = buildTransaction(src, [paymentOp(dst), manageDataOp('a', 'b')], '1');
      const tx2 = buildTransaction(src, [paymentOp(dst)], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 400, transactions: [tx1.envelopeXdr] },
          { sequence: 401, transactions: [tx2.envelopeXdr] },
        ],
        operationTypes: ['payment'],
        ledgerSequences: [400],
      });

      expect(report.totalOperations).toBe(1);
      expect(report.operationTypes).toHaveLength(1);
      expect(report.operationTypes[0].operationType).toBe('payment');
      expect(report.operationTypes[0].operationCount).toBe(1);
    });
  });

  describe('mixed-operation transaction detection', () => {
    it('identifies transactions containing multiple operation types', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const mixed = buildTransaction(src, [paymentOp(dst), manageDataOp('a', 'b')], '1');
      const single = buildTransaction(src, [paymentOp(dst)], '2');

      const report = analyzeOperationTypeDistribution({
        artifacts: [
          { sequence: 1, transactions: [mixed.envelopeXdr, single.envelopeXdr] },
        ],
      });

      expect(report.mixedOperationTransactions).toBeDefined();
      expect(report.mixedOperationTransactions!.length).toBe(1);
      expect(report.mixedOperationTransactions![0].hash).toBe(mixed.hash);
      expect(report.mixedOperationTransactions![0].operationTypes.sort()).toEqual([
        'manageData',
        'payment',
      ]);
    });

    it('does not flag transactions with repeated single operation type as mixed', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const repeated = buildTransaction(src, [paymentOp(dst), paymentOp(dst)], '1');

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [repeated.envelopeXdr] }],
      });

      expect(report.mixedOperationTransactions ?? []).toHaveLength(0);
    });
  });

  describe('unsupported, malformed, empty, and incomplete artifacts', () => {
    it('reports malformed XDR with actionable diagnostics', () => {
      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: ['not-valid-xdr!!!'] }],
      });

      expect(report.errors.length).toBeGreaterThan(0);
      expect(report.errors[0].message).toMatch(/xdr|decode|invalid/i);
      expect(report.totalOperations).toBe(0);
    });

    it('handles empty transaction lists without fabricating classifications', () => {
      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [] }],
      });

      expect(report.totalOperations).toBe(0);
      expect(report.totalTransactions).toBe(0);
      expect(report.operationTypes).toHaveLength(0);
      expect(report.errors).toHaveLength(0);
    });

    it('handles empty artifact list', () => {
      const report = analyzeOperationTypeDistribution({ artifacts: [] });

      expect(report.totalOperations).toBe(0);
      expect(report.totalTransactions).toBe(0);
      expect(report.operationTypes).toHaveLength(0);
    });

    it('reports incomplete transaction artifacts without crashing', () => {
      const file = writeRawLedgerArtifact(tmpDir, 1, [
        { envelopeXdr: undefined },
        { envelopeXdr: '' },
        {},
      ]);

      const report = analyzeOperationTypeDistribution({ files: [file] });

      expect(report.errors.length).toBeGreaterThanOrEqual(1);
      expect(report.totalOperations).toBe(0);
      expect(report.operationTypes).toHaveLength(0);
    });

    it('reports unsupported operation representations without fabricated classifications', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst)]);

      // Craft an envelope with an unknown/unsupported operation type by
      // mutating the operation type discriminant to an invalid value.
      const env = xdr.TransactionEnvelope.fromXDR(built.envelopeXdr, 'base64');
      const txV1 = env.v1().tx();
      const ops = txV1.operations();
      const op = ops[0];
      // Set operation body to an unsupported discriminant (e.g. 9999)
      const unsupportedBody = xdr.OperationBody.fromXDR(
        Buffer.concat([
          Buffer.from([0x00, 0x00, 0x27, 0x0f]), // 9999 as 4-byte int
          Buffer.alloc(0),
        ]),
        'raw',
      );
      // If direct construction fails, fall back to a raw malformed envelope.
      let unsupportedEnvelope: string;
      try {
        const mutatedOp = new xdr.Operation({
          sourceAccount: op.sourceAccount(),
          body: unsupportedBody,
        });
        const mutatedOps = [mutatedOp];
        const mutatedTx = new xdr.Transaction({
          sourceAccount: txV1.sourceAccount(),
          fee: txV1.fee(),
          seqNum: txV1.seqNum(),
          cond: txV1.cond(),
          memo: txV1.memo(),
          operations: mutatedOps,
          ext: txV1.ext(),
        });
        const mutatedEnv = xdr.TransactionEnvelope.envelopeTypeTx(
          new xdr.TransactionV1Envelope({ tx: mutatedTx, signatures: [] }),
        );
        unsupportedEnvelope = mutatedEnv.toXDR('base64');
      } catch {
        unsupportedEnvelope = 'AAAAAgAAAABunsupported';
      }

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [unsupportedEnvelope] }],
      });

      // Either it is reported as an error or as an unsupported type entry,
      // but never as a fabricated known operation type.
      const knownTypes = report.operationTypes.map((t) => t.operationType);
      expect(knownTypes).not.toContain('payment');
      const hasError = report.errors.length > 0;
      const hasUnsupported =
        (report.unsupportedOperations ?? []).length > 0 ||
        report.operationTypes.some((t) => t.supported === false);
      expect(hasError || hasUnsupported).toBe(true);
    });
  });

  describe('optional transaction hash references', () => {
    it('includes transaction hashes when requested', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst)]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
        includeTransactionHashes: true,
      });

      const payment = report.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.transactionHashes).toBeDefined();
      expect(payment.transactionHashes).toContain(built.hash);
    });

    it('omits transaction hashes by default', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst)]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      const payment = report.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.transactionHashes).toBeUndefined();
    });
  });

  describe('deterministic human-readable and JSON output', () => {
    it('produces deterministic human-readable output', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst), manageDataOp('a', 'b')]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      const out1 = formatOperationTypeDistributionReport(report);
      const out2 = formatOperationTypeDistributionReport(report);

      expect(out1).toBe(out2);
      expect(out1).toContain('payment');
      expect(out1).toContain('manageData');
      expect(out1).toMatch(/Total operations/i);
    });

    it('produces deterministic JSON output with structured statistics', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst), paymentOp(dst), manageDataOp('a', 'b')]);

      const report = analyzeOperationTypeDistribution({
        artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
      });

      const json1 = formatOperationTypeDistributionJson(report);
      const json2 = formatOperationTypeDistributionJson(report);

      expect(json1).toBe(json2);

      const parsed = JSON.parse(json1) as OperationTypeDistributionReport;
      expect(parsed.totalOperations).toBe(3);
      expect(parsed.totalTransactions).toBe(1);
      expect(Array.isArray(parsed.operationTypes)).toBe(true);
      const payment = parsed.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.operationCount).toBe(2);
      expect(payment.transactionCount).toBe(1);
      expect(payment.percentage).toBeCloseTo(66.6667, 3);
    });
  });

  describe('integration: reading ledger artifacts from files', () => {
    it('analyzes operation type distribution from ledger artifact files', () => {
      const src = makeKeypair();
      const dst = makeKeypair();

      const tx1 = buildTransaction(src, [paymentOp(dst)], '1');
      const tx2 = buildTransaction(src, [manageDataOp('a', 'b'), paymentOp(dst)], '2');

      const file1 = writeLedgerArtifact(tmpDir, 500, [tx1.envelopeXdr]);
      const file2 = writeLedgerArtifact(tmpDir, 501, [tx2.envelopeXdr]);

      const report = analyzeOperationTypeDistribution({ files: [file1, file2] });

      expect(report.totalOperations).toBe(3);
      expect(report.totalTransactions).toBe(2);
      const payment = report.operationTypes.find((t) => t.operationType === 'payment')!;
      expect(payment.operationCount).toBe(2);
      expect(payment.transactionCount).toBe(2);
      expect(payment.percentage).toBeCloseTo(66.6667, 3);
    });

    it('reports errors for unreadable or invalid artifact files', () => {
      const badFile = path.join(tmpDir, 'bad.json');
      fs.writeFileSync(badFile, '{ not valid json', 'utf8');

      const report = analyzeOperationTypeDistribution({ files: [badFile] });

      expect(report.errors.length).toBeGreaterThan(0);
      expect(report.totalOperations).toBe(0);
    });
  });

  describe('no network IO', () => {
    it('does not perform network requests during analysis', () => {
      const src = makeKeypair();
      const dst = makeKeypair();
      const built = buildTransaction(src, [paymentOp(dst)]);

      // Spy on global fetch to ensure it is never called.
      const originalFetch = globalThis.fetch;
      let fetchCalled = false;
      // @ts-expect-error - test override
      globalThis.fetch = (...args: unknown[]) => {
        fetchCalled = true;
        return Promise.reject(new Error('network IO should not occur'));
      };

      try {
        const report = analyzeOperationTypeDistribution({
          artifacts: [{ sequence: 1, transactions: [built.envelopeXdr] }],
        });
        expect(report.totalOperations).toBe(1);
        expect(fetchCalled).toBe(false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});