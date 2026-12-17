import nock from 'nock';
import { Command } from 'commander';
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  compareTransactionFeeEstimates,
  estimateTransactionFee,
  FEE_ESTIMATION_DISCLAIMER,
  formatFeeComparisonReport,
  formatTransactionFeeEstimate,
  HorizonFeeStatsInput,
  SorobanSimulationInput,
  stroopsToXlm,
} from '../src/services/tx-fee-estimator';
import { registerTxFeeEstimatorCommands } from '../src/cli/commands/tx-fee-estimator';

const SRC = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const DST = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const FEE_SRC = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();
const CONTRACT_ID = Buffer.alloc(32, 7);
const MOCK_HORIZON = 'https://horizon-mock.stellar.test';

function classicTx(ops: number, feePerOp = '100'): string {
  const b = new TransactionBuilder(new Account(SRC, '100'), {
    fee: feePerOp,
    networkPassphrase: Networks.TESTNET,
  });
  for (let i = 0; i < ops; i += 1) {
    b.addOperation(
      Operation.payment({ destination: DST, asset: Asset.native(), amount: `${i + 1}` }),
    );
  }
  return b.setTimeout(30).build().toXDR();
}

function feeBumpTx(innerOps: number, outerFee = '500'): string {
  const inner = TransactionBuilder.fromXDR(classicTx(innerOps, '100'), Networks.TESTNET);
  return TransactionBuilder.buildFeeBumpTransaction(
    FEE_SRC,
    outerFee,
    inner as Exclude<typeof inner, ReturnType<typeof TransactionBuilder.buildFeeBumpTransaction>>,
    Networks.TESTNET,
  ).toXDR();
}

function sorobanTx(opts: { declaredFee?: string; embeddedResourceFee?: string } = {}): string {
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: xdr.ScAddress.scAddressTypeContract(CONTRACT_ID),
      functionName: 'transfer',
      args: [],
    }),
  );
  const b = new TransactionBuilder(new Account(SRC, '200'), {
    fee: opts.declaredFee ?? '250000',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeHostFunction({ func, auth: [] }));

  if (opts.embeddedResourceFee !== undefined) {
    b.setSorobanData(
      new SorobanDataBuilder()
        .setResourceFee(opts.embeddedResourceFee)
        .setResources(100000, 256, 128)
        .build(),
    );
  }
  return b.setTimeout(30).build().toXDR();
}

const FEE_STATS: HorizonFeeStatsInput = {
  last_ledger: '54321000',
  last_ledger_base_fee: '100',
  ledger_capacity_usage: '0.65',
  fee_charged: {
    min: '100',
    mode: '100',
    p10: '100',
    p50: '200',
    p95: '1000',
    p99: '5000',
    max: '25000',
  },
  max_fee: {
    min: '100',
    mode: '1000',
    p10: '100',
    p50: '1000',
    p95: '5000',
    p99: '50000',
    max: '100000',
  },
};

const SIM_OK: SorobanSimulationInput = { minResourceFee: '185420', latestLedger: 54321005 };

describe('Stellar Network Transaction Fee Estimator (ISSUE-315)', () => {
  afterEach(() => nock.cleanAll());

  it('converts stroops to XLM accurately and rejects malformed values', () => {
    expect(stroopsToXlm(0n)).toBe('0.0000000');
    expect(stroopsToXlm(100n)).toBe('0.0000100');
    expect(stroopsToXlm('10000000')).toBe('1.0000000');
    expect(stroopsToXlm(123456789n)).toBe('12.3456789');
    expect(stroopsToXlm(-500n)).toBe('-0.0000500');
    expect(stroopsToXlm(99999999999999999n)).toBe('9999999999.9999999');
    expect(() => stroopsToXlm('12.34')).toThrow(/Invalid stroop amount/);
    expect(() => stroopsToXlm('abc')).toThrow(/Invalid stroop amount/);
  });

  it('estimates single-op classic transaction using protocol default base fee', async () => {
    const res = await estimateTransactionFee({ envelopeXdr: classicTx(1, '100') });
    expect(res.status).toBe('ok');
    expect(res.transactionKind).toBe('classic');
    expect(res.soroban).toBeNull();
    expect(res.classic?.baseFeeSource).toBe('protocol_default');
    expect(res.classic?.minimumFee).toEqual({ stroops: '100', xlm: '0.0000100' });
    expect(res.classic?.declaredMeetsMinimum).toBe(true);
    expect(res.assumptions.length).toBeGreaterThan(0);
  });

  it('scales classic minimum fee across different operation counts', async () => {
    const e3 = await estimateTransactionFee({
      envelopeXdr: classicTx(3, '100'),
      baseFeeStroops: 100,
    });
    const e7 = await estimateTransactionFee({
      envelopeXdr: classicTx(7, '100'),
      baseFeeStroops: 100,
    });
    expect(e3.operationCount).toBe(3);
    expect(e3.classic?.minimumFee).toEqual({ stroops: '300', xlm: '0.0000300' });
    expect(e7.operationCount).toBe(7);
    expect(e7.classic?.minimumFee).toEqual({ stroops: '700', xlm: '0.0000700' });
  });

  it('applies explicit baseFeeStroops and flags declared fee shortfalls', async () => {
    const res = await estimateTransactionFee({
      envelopeXdr: classicTx(4, '100'),
      baseFeeStroops: 250,
    });
    expect(res.classic?.baseFeeSource).toBe('explicit');
    expect(res.classic?.minimumFee).toEqual({ stroops: '1000', xlm: '0.0001000' });
    expect(res.classic?.declaredMeetsMinimum).toBe(false);
    expect(res.classic?.shortfall).toEqual({ stroops: '600', xlm: '0.0000600' });
    expect(res.warnings.some((w) => w.includes('below the calculated minimum'))).toBe(true);
  });

  it('applies CAP-0015 fee-bump minimum rule (inner ops + 1 outer unit)', async () => {
    const res = await estimateTransactionFee({
      envelopeXdr: feeBumpTx(2, '300'),
      baseFeeStroops: 100,
    });
    expect(res.transactionKind).toBe('fee_bump');
    expect(res.classic?.effectiveOperationUnits).toBe(3);
    expect(res.classic?.minimumFee).toEqual({ stroops: '300', xlm: '0.0000300' });
    expect(res.innerDeclaredFee).toEqual({ stroops: '200', xlm: '0.0000200' });
  });

  it('supports configurable offline fee assumptions', async () => {
    const res = await estimateTransactionFee({
      envelopeXdr: classicTx(2, '500'),
      offlineAssumptions: { baseFeeStroops: 300 },
    });
    expect(res.classic?.baseFeeSource).toBe('offline_assumption');
    expect(res.classic?.minimumFee).toEqual({ stroops: '600', xlm: '0.0000600' });
  });

  it('fetches Horizon /fee_stats read-only and separates observed stats from minimums', async () => {
    const scope = nock(MOCK_HORIZON).get('/fee_stats').reply(200, FEE_STATS);
    const res = await estimateTransactionFee({
      envelopeXdr: classicTx(2, '500'),
      horizonUrl: MOCK_HORIZON,
    });

    expect(scope.isDone()).toBe(true);
    expect(res.classic?.baseFeeSource).toBe('horizon_fee_stats');
    expect(res.classic?.minimumFee).toEqual({ stroops: '200', xlm: '0.0000200' });
    expect(res.observedNetworkConditions.available).toBe(true);
    expect(res.observedNetworkConditions.classification).toBe(
      'historical_observation_not_guaranteed',
    );
    expect(res.observedNetworkConditions.observedScaledReferenceFees?.p50Total).toEqual({
      stroops: '400',
      xlm: '0.0000400',
    });
    expect(res.observedNetworkConditions.observedScaledReferenceFees?.p99Total).toEqual({
      stroops: '10000',
      xlm: '0.0010000',
    });
  });

  it('degrades gracefully when Horizon /fee_stats returns HTTP 503 or malformed fields', async () => {
    nock(MOCK_HORIZON).get('/fee_stats').reply(503, { title: 'Unavailable' });
    const down = await estimateTransactionFee({
      envelopeXdr: classicTx(1, '100'),
      horizonUrl: MOCK_HORIZON,
      baseFeeStroops: 150,
    });
    expect(down.status).toBe('ok');
    expect(down.observedNetworkConditions.available).toBe(false);
    expect(down.observedNetworkConditions.unavailableReason).toMatch(/Failed to retrieve Horizon/);

    const malformed = await estimateTransactionFee({
      envelopeXdr: classicTx(2, '200'),
      feeStats: {
        last_ledger_base_fee: 'bad',
        ledger_capacity_usage: 'NaN',
        fee_charged: { p50: 'x' },
      },
    });
    expect(malformed.status).toBe('ok');
    expect(malformed.observedNetworkConditions.available).toBe(false);
    expect(malformed.classic?.baseFeeSource).toBe('protocol_default');
  });

  it('estimates Soroban fees from simulation without applying classic op-count formula', async () => {
    const res = await estimateTransactionFee({
      envelopeXdr: sorobanTx({ declaredFee: '250000' }),
      baseFeeStroops: 100,
      sorobanSimulation: SIM_OK,
      feeStats: FEE_STATS,
    });
    expect(res.status).toBe('ok');
    expect(res.transactionKind).toBe('soroban');
    expect(res.classic).toBeNull();
    expect(res.soroban?.resourceFee).toEqual({ stroops: '185420', xlm: '0.0185420' });
    expect(res.soroban?.estimatedMinimumTotalFee).toEqual({ stroops: '185520', xlm: '0.0185520' });
    expect(res.observedNetworkConditions.observedScaledReferenceFees).toBeNull();
  });

  it('handles Soroban restorePreamble, embedded sorobanData, missing inputs, and simulation errors', async () => {
    const withRestore = await estimateTransactionFee({
      envelopeXdr: sorobanTx({ declaredFee: '300000' }),
      baseFeeStroops: 100,
      sorobanSimulation: { minResourceFee: '150000', restorePreamble: { minResourceFee: '75000' } },
    });
    expect(withRestore.soroban?.estimatedTotalWithRestoreFee).toEqual({
      stroops: '225100',
      xlm: '0.0225100',
    });

    const embedded = await estimateTransactionFee({
      envelopeXdr: sorobanTx({ declaredFee: '200000', embeddedResourceFee: '120000' }),
      baseFeeStroops: 100,
    });
    expect(embedded.status).toBe('ok');
    expect(embedded.soroban?.resourceFeeSource).toBe('envelope_soroban_data');
    expect(embedded.soroban?.estimatedMinimumTotalFee).toEqual({
      stroops: '120100',
      xlm: '0.0120100',
    });

    const missing = await estimateTransactionFee({
      envelopeXdr: sorobanTx({ declaredFee: '1000' }),
    });
    expect(missing.status).toBe('incomplete');
    expect(missing.soroban?.estimatedMinimumTotalFee).toBeNull();
    expect(missing.missingInputs[0]).toMatch(/minResourceFee/);

    const simErr = await estimateTransactionFee({
      envelopeXdr: sorobanTx(),
      sorobanSimulation: { error: 'HostError: Error(Contract, #4)' },
    });
    expect(simErr.status).toBe('incomplete');
    expect(simErr.missingInputs.some((m) => m.includes('HostError'))).toBe(true);
  });

  it('returns structured invalid status for empty and malformed envelopes', async () => {
    const empty = await estimateTransactionFee({ envelopeXdr: '   ' });
    const bad = await estimateTransactionFee({ envelopeXdr: 'not-valid-xdr!!!' });
    expect(empty.status).toBe('invalid');
    expect(bad.status).toBe('invalid');
    expect(bad.error).toMatch(/Invalid transaction envelope XDR/);
  });

  it('compares multiple envelopes with different operation counts and types deterministically', async () => {
    const report = await compareTransactionFeeEstimates({
      defaults: { baseFeeStroops: 100 },
      items: [
        { label: 'tx-1-op', envelopeXdr: classicTx(1, '100') },
        { label: 'tx-5-op', envelopeXdr: classicTx(5, '500') },
        { label: 'soroban-call', envelopeXdr: sorobanTx(), sorobanSimulation: SIM_OK },
      ],
    });
    expect(report.totalCompared).toBe(3);
    expect(report.counts).toEqual({
      classic: 2,
      feeBump: 0,
      soroban: 1,
      invalid: 0,
      incomplete: 0,
    });
    expect(report.lowestMinimumFee?.label).toBe('tx-1-op');
    expect(report.highestMinimumFee?.label).toBe('soroban-call');
    expect(report.spread).toEqual({ stroops: '185420', xlm: '0.0185420' });
    expect(report.comparisons[1].operationDeltaFromBaseline).toBe(4);
    expect(report.comparisons[1].deltaFromBaseline).toEqual({ stroops: '400', xlm: '0.0000400' });
  });

  it('produces deterministic reports, never guarantees inclusion, and wires estimate-tx-fee CLI', async () => {
    const estA = await estimateTransactionFee({
      envelopeXdr: classicTx(2, '500'),
      baseFeeStroops: 100,
      feeStats: FEE_STATS,
    });
    const estB = await estimateTransactionFee({
      envelopeXdr: classicTx(2, '500'),
      baseFeeStroops: 100,
      feeStats: FEE_STATS,
    });
    expect(JSON.stringify(estA)).toBe(JSON.stringify(estB));
    expect(estA.disclaimer).toBe(FEE_ESTIMATION_DISCLAIMER);

    const text = formatTransactionFeeEstimate(estA);
    expect(text).toContain('Calculated Classic Minimum Fee (Protocol Rule)');
    expect(text).toContain(
      'Observed Network Fee Conditions (Historical Observation — Not Guaranteed)',
    );
    expect(text.toLowerCase()).not.toContain('guarantees inclusion');

    const cmp = await compareTransactionFeeEstimates({
      defaults: { baseFeeStroops: 100 },
      items: [
        { label: 'a', envelopeXdr: classicTx(1, '100') },
        { label: 'b', envelopeXdr: classicTx(3, '300') },
      ],
    });
    expect(formatFeeComparisonReport(cmp)).toContain('do not guarantee transaction inclusion');

    const program = new Command();
    registerTxFeeEstimatorCommands(program);
    const chunks: string[] = [];
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation(((c: string) => {
      chunks.push(String(c));
      return true;
    }) as typeof process.stdout.write);
    try {
      await program.parseAsync([
        'node',
        'stellar-api-inspector',
        'estimate-tx-fee',
        classicTx(2, '200'),
        '--base-fee',
        '100',
        '--json',
      ]);
    } finally {
      spy.mockRestore();
    }
    const parsed = JSON.parse(chunks.join(''));
    expect(parsed.status).toBe('ok');
    expect(parsed.classic.minimumFee).toEqual({ stroops: '200', xlm: '0.0000200' });
  });
});
