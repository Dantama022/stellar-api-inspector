import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr as Xdr,
} from '@stellar/stellar-sdk';
import { runTransactionPreflight } from '../src/services/transaction-preflight';
import { formatTransactionPreflightReport } from '../src/output/transaction-preflight-report';
import { readTransactionInputFile } from '../src/cli/commands/issue-401';

const source = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const dest = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
const issuer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));
const USD = new Asset('USD', issuer.publicKey());
const NOW = 1_800_000_000;

function build(
  ops: Xdr.Operation[],
  opts: {
    fee?: string;
    timeout?: number;
    seq?: string;
    timebounds?: { minTime: number; maxTime: number };
  } = {},
) {
  const builder = new TransactionBuilder(new Account(source.publicKey(), opts.seq ?? '100'), {
    fee: opts.fee ?? '100',
    networkPassphrase: Networks.TESTNET,
    ...(opts.timebounds ? { timebounds: opts.timebounds } : {}),
  });
  ops.forEach((op) => builder.addOperation(op));
  if (!opts.timebounds) builder.setTimeout(opts.timeout ?? 0);
  return builder.build();
}

const validTimebounds = { minTime: 0, maxTime: NOW + 300 };

function codes(report: { findings: { code: string }[] }) {
  return report.findings.map((f) => f.code);
}

describe('transaction preflight (ISSUE-401)', () => {
  it('accepts a valid native payment and marks ledger checks inconclusive offline', async () => {
    const tx = build(
      [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '10' })],
      { timebounds: validTimebounds },
    );
    const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });

    expect(report.valid).toBe(true);
    expect(report.envelopeType).toBe('transaction');
    expect(report.hash).toBe(tx.hash().toString('hex'));
    expect(report.networkChecks).toBe('skipped');
    expect(report.summary.errors).toBe(0);
    const seq = report.findings.find((f) => f.code === 'SEQUENCE_REQUIRES_LEDGER_STATE');
    expect(seq).toMatchObject({ severity: 'inconclusive', component: 'envelope' });
  });

  it('validates each operation in a multi-operation transaction and names the component', async () => {
    const tx = build(
      [
        Operation.createAccount({ destination: dest.publicKey(), startingBalance: '0.5' }),
        Operation.changeTrust({ asset: USD }),
        Operation.payment({ destination: dest.publicKey(), asset: USD, amount: '5' }),
        Operation.manageSellOffer({ selling: USD, buying: USD, amount: '1', price: '1' }),
      ],
      { fee: '400', timebounds: validTimebounds },
    );
    const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });

    expect(report.operationCount).toBe(4);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'STARTING_BALANCE_BELOW_RESERVE',
          component: 'operation[0]',
          operationType: 'createAccount',
          severity: 'warning',
        }),
        expect.objectContaining({
          code: 'TRUSTLINE_REQUIRES_LEDGER_STATE',
          component: 'operation[2]',
          severity: 'inconclusive',
        }),
        expect.objectContaining({
          code: 'SAME_ASSET_OFFER',
          component: 'operation[3]',
          severity: 'error',
        }),
      ]),
    );
    expect(report.valid).toBe(false);
  });

  it.each([
    [
      'self trustline',
      () => [Operation.changeTrust({ asset: new Asset('ABC', source.publicKey()) })],
      'SELF_TRUSTLINE',
    ],
    [
      'account merge into itself',
      () => [Operation.accountMerge({ destination: source.publicKey() })],
      'DESTINATION_IS_SOURCE',
    ],
    [
      'offer deletion without offerId',
      () => [
        Operation.manageBuyOffer({
          selling: Asset.native(),
          buying: USD,
          buyAmount: '0',
          price: '1',
        }),
      ],
      'DELETE_WITHOUT_OFFER_ID',
    ],
    [
      'account creation for the source itself',
      () => [Operation.createAccount({ destination: source.publicKey(), startingBalance: '2' })],
      'DESTINATION_IS_SOURCE',
    ],
  ])('reports %s as an error', async (_name, ops, code) => {
    const tx = build(ops(), { timebounds: validTimebounds });
    const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });
    const finding = report.findings.find((f) => f.code === code);
    expect(finding).toMatchObject({ severity: 'error', component: 'operation[0]' });
    expect(report.valid).toBe(false);
  });

  it('warns when the master key is disabled', async () => {
    const tx = build([Operation.setOptions({ masterWeight: 0 })], { timebounds: validTimebounds });
    const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });
    expect(codes(report)).toContain('MASTER_KEY_DISABLED');
    expect(report.valid).toBe(true);
  });

  it('detects envelope configuration problems', async () => {
    const lowFee = build(
      [
        Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' }),
        Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' }),
      ],
      { fee: '40', timeout: 0 },
    );
    const lowFeeReport = await runTransactionPreflight({ xdr: lowFee.toXDR(), now: NOW });
    expect(codes(lowFeeReport)).toEqual(
      expect.arrayContaining(['FEE_BELOW_MINIMUM', 'NO_MAX_TIME']),
    );

    const expired = build(
      [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
      { timebounds: { minTime: 0, maxTime: NOW - 10 } },
    );
    expect(codes(await runTransactionPreflight({ xdr: expired.toXDR(), now: NOW }))).toContain(
      'EXPIRED_TIME_BOUNDS',
    );

    const inverted = build(
      [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
      { timebounds: { minTime: NOW + 100, maxTime: NOW + 50 } },
    );
    expect(codes(await runTransactionPreflight({ xdr: inverted.toXDR(), now: NOW }))).toContain(
      'INVALID_TIME_BOUNDS',
    );
  });

  it('flags a Soroban operation combined with others and missing soroban data', async () => {
    const invoke = Operation.invokeContractFunction({
      contract: 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE',
      function: 'hello',
      args: [],
    });
    const tx = build(
      [
        invoke,
        Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' }),
      ],
      { fee: '200', timebounds: validTimebounds },
    );
    const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });
    expect(codes(report)).toEqual(
      expect.arrayContaining([
        'SOROBAN_OPERATION_NOT_ALONE',
        'MISSING_SOROBAN_DATA',
        'SIMULATION_REQUIRED',
      ]),
    );
  });

  it('reports unsupported operation types without failing the inspection', async () => {
    const tx = build([Operation.inflation({})], { timebounds: validTimebounds });
    const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });
    expect(report.findings.find((f) => f.code === 'UNSUPPORTED_OPERATION')).toMatchObject({
      severity: 'info',
      component: 'operation[0]',
      operationType: 'inflation',
    });
    expect(report.valid).toBe(true);
  });

  it('validates fee-bump envelopes', async () => {
    const inner = build(
      [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
      { fee: '500', timebounds: validTimebounds },
    );
    inner.sign(source);
    const bump = TransactionBuilder.buildFeeBumpTransaction(dest, '600', inner, Networks.TESTNET);
    const report = await runTransactionPreflight({ xdr: bump.toXDR(), now: NOW });
    expect(report.envelopeType).toBe('fee_bump');
    expect(report.sourceAccount).toBe(source.publicKey());
    expect(report.findings.filter((f) => f.component === 'fee-bump')).toHaveLength(0);

    // The SDK builder refuses a lower rate, so lower the outer fee in the XDR directly.
    const env = Xdr.TransactionEnvelope.fromXDR(bump.toXDR(), 'base64');
    env.feeBump().tx().fee(Xdr.Int64.fromString('300'));
    const lowered = await runTransactionPreflight({ xdr: env.toXDR('base64'), now: NOW });
    expect(lowered.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'FEE_BUMP_RATE_NOT_HIGHER', component: 'fee-bump' }),
      ]),
    );
  });

  it('rejects malformed and empty envelopes with actionable messages', async () => {
    const malformed = await runTransactionPreflight({ xdr: 'not-xdr' });
    expect(malformed.valid).toBe(false);
    expect(malformed.envelopeType).toBeNull();
    expect(malformed.findings[0]).toMatchObject({
      code: 'MALFORMED_ENVELOPE',
      component: 'envelope',
    });
    expect(malformed.findings[0].suggestion).toBeDefined();

    const empty = await runTransactionPreflight({ xdr: '   ' });
    expect(empty.findings[0].code).toBe('EMPTY_INPUT');
  });

  it('does not modify the supplied transaction', async () => {
    const tx = build(
      [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
      { timebounds: validTimebounds },
    );
    tx.sign(source);
    const xdr = tx.toXDR();
    const copy = String(xdr);
    const report = await runTransactionPreflight({ xdr, now: NOW });
    expect(xdr).toBe(copy);
    expect(TransactionBuilder.fromXDR(xdr, Networks.TESTNET).signatures).toHaveLength(1);
    expect(report.hash).toBe(tx.hash().toString('hex'));
  });

  describe('network checks', () => {
    const horizonUrl = 'https://horizon.example';
    function fakeFetch(accounts: Record<string, { sequence: string; balances?: any[] }>) {
      return jest.fn(async (url: string) => {
        const id = url.split('/accounts/')[1];
        const account = accounts[id];
        return {
          ok: !!account,
          status: account ? 200 : 404,
          json: async () => account,
        } as Response;
      }) as unknown as typeof fetch;
    }

    it('confirms sequence and flags missing destination trustlines', async () => {
      const tx = build(
        [Operation.payment({ destination: dest.publicKey(), asset: USD, amount: '1' })],
        { seq: '100', timebounds: validTimebounds },
      );
      const fetchFn = fakeFetch({
        [source.publicKey()]: { sequence: '100' },
        [dest.publicKey()]: { sequence: '5', balances: [{ asset_type: 'native' }] },
      });
      const report = await runTransactionPreflight({
        xdr: tx.toXDR(),
        now: NOW,
        horizonUrl,
        fetchFn,
      });
      expect(report.networkChecks).toBe('performed');
      expect(codes(report)).toEqual(
        expect.arrayContaining(['SEQUENCE_MATCHES_LEDGER', 'TRUSTLINE_MISSING']),
      );
      expect(codes(report)).not.toContain('SEQUENCE_REQUIRES_LEDGER_STATE');
      expect(codes(report)).not.toContain('TRUSTLINE_REQUIRES_LEDGER_STATE');
    });

    it('reports sequence mismatches and missing accounts', async () => {
      const tx = build(
        [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
        { seq: '100', timebounds: validTimebounds },
      );
      const fetchFn = fakeFetch({ [source.publicKey()]: { sequence: '200' } });
      const report = await runTransactionPreflight({
        xdr: tx.toXDR(),
        now: NOW,
        horizonUrl,
        fetchFn,
      });
      expect(codes(report)).toEqual(
        expect.arrayContaining(['SEQUENCE_MISMATCH', 'DESTINATION_NOT_FOUND']),
      );
    });

    it('keeps findings inconclusive when the network lookup fails', async () => {
      const tx = build(
        [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
        { timebounds: validTimebounds },
      );
      const fetchFn = jest.fn(async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch;
      const report = await runTransactionPreflight({
        xdr: tx.toXDR(),
        now: NOW,
        horizonUrl,
        fetchFn,
      });
      const failed = report.findings.filter((f) => f.code === 'NETWORK_CHECK_FAILED');
      expect(failed.length).toBeGreaterThan(0);
      expect(failed.every((f) => f.severity === 'inconclusive')).toBe(true);
    });
  });

  describe('input and output', () => {
    const tx = build(
      [Operation.payment({ destination: dest.publicKey(), asset: Asset.native(), amount: '1' })],
      { timebounds: validTimebounds },
    );
    let dir: string;
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('reads raw XDR and JSON transaction input files', () => {
      const raw = path.join(dir, 'tx.xdr');
      fs.writeFileSync(raw, `${tx.toXDR()}\n`);
      expect(readTransactionInputFile(raw)).toBe(tx.toXDR());

      const json = path.join(dir, 'tx.json');
      fs.writeFileSync(json, JSON.stringify({ envelope_xdr: tx.toXDR() }));
      expect(readTransactionInputFile(json)).toBe(tx.toXDR());

      const bad = path.join(dir, 'bad.json');
      fs.writeFileSync(bad, JSON.stringify({ other: 1 }));
      expect(() => readTransactionInputFile(bad)).toThrow(/"xdr"/);
    });

    it('renders the same findings in terminal and JSON output', async () => {
      const report = await runTransactionPreflight({ xdr: tx.toXDR(), now: NOW });
      const text = formatTransactionPreflightReport(report);
      const json = JSON.parse(JSON.stringify({ ok: true, data: report }));
      expect(json.ok).toBe(true);
      for (const f of json.data.findings) expect(text).toContain(f.code);
      expect(text).toContain(`${report.summary.errors} error(s)`);
    });
  });
});
