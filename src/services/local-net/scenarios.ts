/**
 * Integration scenarios for a local Stellar network (ISSUE-397).
 *
 * Scenarios call the same inspector functions the CLI uses and compare their
 * output with fixtures whose values are fixed in advance. Each scenario works
 * on its own accounts, derived from the run seed, and never reads user keys.
 */

import assert from 'assert';
import { createHash } from 'crypto';
import {
  Account,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { auditAccount } from '../../inspectors/account';
import { fetchLedger, inspectHorizon } from '../../inspectors/horizon';
import { inspectSoroban } from '../../inspectors/soroban';
import { runTxTest } from '../../inspectors/tx-test';
import { inspectSorobanContract } from '../soroban-contract';
import { LocalNetConfig, LocalService } from './config';
import { request, rpcCall, sleep } from './http';

export const FIXTURES = {
  assetCode: 'LOCALT',
  subjectBalance: '100.0000000',
  trustLimit: '1000.0000000',
  payment: '250.5000000',
  dataName: 'inspector.fixture',
  dataValue: 'local-net',
  mintAmount: 50_000_000n,
} as const;

export interface ScenarioContext {
  config: LocalNetConfig;
  signal: AbortSignal;
  /** Deterministic disposable keypair for a role within this scenario. */
  account(role: string): Keypair;
  /** Run one named step, attributing any failure to `service`. */
  step<T>(service: LocalService, name: string, fn: () => Promise<T>): Promise<T>;
}

export interface Scenario {
  id: string;
  title: string;
  requires: LocalService[];
  run(ctx: ScenarioContext): Promise<void>;
}

/** Derive a keypair from the run seed. Such keys are public: never fund them elsewhere. */
export function deriveAccount(seed: string, scenario: string, role: string): Keypair {
  const digest = createHash('sha256')
    .update(['stellar-api-inspector/local-net', seed, scenario, role].join('\0'))
    .digest();
  return Keypair.fromRawEd25519Seed(digest);
}

/** The endpoint of a service listed in the scenario's `requires`. */
function endpoint(ctx: ScenarioContext, service: LocalService): string {
  const url = ctx.config.endpoints[service];
  assert(url, `${service} endpoint is not configured`);
  return url;
}

/**
 * Retry until `fn` yields a value. Services ingest ledgers at different speeds,
 * especially on a busy machine; the scenario time limit bounds the wait.
 */
async function poll<T>(ctx: ScenarioContext, fn: () => Promise<T | undefined>): Promise<T> {
  for (;;) {
    ctx.signal.throwIfAborted();
    const value = await fn();
    if (value !== undefined) return value;
    await sleep(500, ctx.signal);
  }
}

function fund(ctx: ScenarioContext, keypair: Keypair): Promise<void> {
  return ctx.step('friendbot', 'fund a disposable account', async () => {
    const { status, body } = await request(
      `${endpoint(ctx, 'friendbot')}?addr=${keypair.publicKey()}`,
      {},
      ctx.config.timeouts.scenarioMs,
    );
    assert.strictEqual(
      status,
      200,
      `Friendbot returned HTTP ${status}: ${body?.detail ?? 'no detail'} ` +
        '(a seed can only be used once per network)',
    );
  });
}

async function horizonGet(ctx: ScenarioContext, path: string): Promise<any> {
  const { status, body } = await request(
    `${endpoint(ctx, 'horizon')}${path}`,
    {},
    ctx.config.timeouts.requestMs,
  );
  assert.strictEqual(status, 200, `GET ${path} returned HTTP ${status}`);
  return body;
}

/** Friendbot can answer before Horizon has ingested the ledger with the new account. */
async function fundAndAwait(ctx: ScenarioContext, keypair: Keypair): Promise<void> {
  await fund(ctx, keypair);
  await ctx.step('horizon', 'wait for the funded account', () =>
    poll(ctx, async () => {
      const url = `${endpoint(ctx, 'horizon')}/accounts/${keypair.publicKey()}`;
      const { status } = await request(url, {}, ctx.config.timeouts.requestMs);
      if (status === 404) return undefined;
      assert.strictEqual(status, 200, `Horizon returned HTTP ${status}`);
      return true;
    }),
  );
}

async function loadAccount(ctx: ScenarioContext, keypair: Keypair): Promise<Account> {
  const { sequence } = await horizonGet(ctx, `/accounts/${keypair.publicKey()}`);
  return new Account(keypair.publicKey(), sequence);
}

function submit(ctx: ScenarioContext, envelope: string) {
  return request(
    `${endpoint(ctx, 'horizon')}/transactions`,
    { method: 'POST', body: new URLSearchParams({ tx: envelope }) },
    ctx.config.timeouts.scenarioMs,
  );
}

function nativeBalance(account: { balances: any[] }): string {
  return account.balances.find((b) => b.asset_type === 'native').balance;
}

const accountInspection: Scenario = {
  id: 'account-inspection',
  title: 'Account inspection reports balances, trustlines, data and signers',
  requires: ['horizon', 'friendbot'],
  async run(ctx) {
    const issuer = ctx.account('issuer');
    const subject = ctx.account('subject');
    const asset = new Asset(FIXTURES.assetCode, issuer.publicKey());
    await fundAndAwait(ctx, issuer);

    await ctx.step('horizon', 'create the fixture account', async () => {
      const source = subject.publicKey();
      const tx = new TransactionBuilder(await loadAccount(ctx, issuer), {
        fee: BASE_FEE,
        networkPassphrase: ctx.config.networkPassphrase,
      })
        .addOperation(
          Operation.createAccount({
            destination: source,
            startingBalance: FIXTURES.subjectBalance,
          }),
        )
        .addOperation(Operation.changeTrust({ asset, limit: FIXTURES.trustLimit, source }))
        .addOperation(
          Operation.manageData({ name: FIXTURES.dataName, value: FIXTURES.dataValue, source }),
        )
        .addOperation(Operation.payment({ destination: source, asset, amount: FIXTURES.payment }))
        .setTimeout(60)
        .build();
      tx.sign(issuer, subject);
      const { status, body } = await submit(ctx, tx.toXDR());
      const codes = JSON.stringify(body?.extras?.result_codes);
      assert.strictEqual(status, 200, `fixture transaction failed: HTTP ${status} ${codes}`);
    });

    await ctx.step('horizon', 'inspect the account and compare with fixtures', async () => {
      const audit = await auditAccount(endpoint(ctx, 'horizon'), subject.publicKey());
      assert(audit, 'the account inspector returned no result');
      const credit = audit.balances.find((b) => b.assetCode === FIXTURES.assetCode);
      const native = audit.balances.find((b) => b.assetType === 'native');
      assert.deepStrictEqual(
        {
          accountId: audit.accountId,
          subentryCount: audit.subentryCount,
          native: native?.balance,
          credit: [credit?.assetIssuer, credit?.balance, credit?.limit],
          data: audit.dataEntries.map((d) => [d.name, d.decodedValue]),
          signers: audit.signers.map((s) => [s.key, s.weight]),
          authRequired: audit.flags.authRequired,
        },
        {
          accountId: subject.publicKey(),
          subentryCount: 2,
          native: FIXTURES.subjectBalance,
          credit: [issuer.publicKey(), FIXTURES.payment, FIXTURES.trustLimit],
          data: [[FIXTURES.dataName, FIXTURES.dataValue]],
          signers: [[subject.publicKey(), 1]],
          authRequired: false,
        },
      );
    });
  },
};

const transactionSubmission: Scenario = {
  id: 'transaction-submission',
  title: 'Transactions are accepted only with the configured network passphrase',
  requires: ['horizon', 'friendbot'],
  async run(ctx) {
    const sender = ctx.account('sender');
    const horizon = endpoint(ctx, 'horizon');
    const { networkPassphrase } = ctx.config;
    const path = `/accounts/${sender.publicKey()}`;
    await fundAndAwait(ctx, sender);
    const before = await ctx.step('horizon', 'read the starting balance', async () =>
      nativeBalance(await horizonGet(ctx, path)),
    );

    const hash = await ctx.step('horizon', 'submit a payment', async () => {
      const result = await runTxTest({
        secretKey: sender.secret(),
        horizonUrl: horizon,
        networkPassphrase,
      });
      assert(result.success && result.transactionHash, `submission failed: ${result.error}`);
      return result.transactionHash;
    });

    await ctx.step('horizon', 'verify the recorded transaction', async () => {
      const recorded = await horizonGet(ctx, `/transactions/${hash}`);
      assert.strictEqual(recorded.successful, true);
      assert.strictEqual(recorded.source_account, sender.publicKey());
      assert.strictEqual(String(recorded.fee_charged), BASE_FEE);
      // The hash commits to the passphrase, so equality proves which one was signed.
      const envelope = TransactionBuilder.fromXDR(recorded.envelope_xdr, networkPassphrase);
      assert.strictEqual(envelope.hash().toString('hex'), hash);
    });

    await ctx.step('horizon', 'reject a transaction signed for another network', async () => {
      const tx = new TransactionBuilder(await loadAccount(ctx, sender), {
        fee: BASE_FEE,
        networkPassphrase: `${networkPassphrase} (deliberately wrong)`,
      })
        .addOperation(Operation.manageData({ name: 'must-not-exist', value: '1' }))
        .setTimeout(60)
        .build();
      tx.sign(sender);
      const { status, body } = await submit(ctx, tx.toXDR());
      assert.strictEqual(status, 400, `expected a rejection, got HTTP ${status}`);
      assert.strictEqual(body?.extras?.result_codes?.transaction, 'tx_bad_auth');
    });

    await ctx.step('horizon', 'verify that only one fee was charged', async () => {
      const stroops = (amount: string) => BigInt(amount.replace('.', ''));
      const after = nativeBalance(await horizonGet(ctx, path));
      assert.strictEqual(stroops(before) - stroops(after), BigInt(BASE_FEE));
    });
  },
};

const ledgerRetrieval: Scenario = {
  id: 'ledger-retrieval',
  title: 'Ledger retrieval returns a consistent hash chain',
  requires: ['horizon'],
  async run(ctx) {
    const horizon = endpoint(ctx, 'horizon');
    const latest = await ctx.step('horizon', 'inspect the Horizon endpoint', async () => {
      const info = await inspectHorizon(horizon);
      assert.strictEqual(info.status, 'online');
      assert.strictEqual(info.networkPassphrase, ctx.config.networkPassphrase);
      assert(info.historyLatestLedger, 'Horizon reported no latest ledger');
      return info.historyLatestLedger;
    });
    await ctx.step('horizon', 'retrieve two consecutive ledgers', async () => {
      const [parent, child] = await Promise.all([
        fetchLedger(horizon, latest - 1),
        fetchLedger(horizon, latest),
      ]);
      assert(parent && child, `ledger ${latest - 1} or ${latest} was not found`);
      assert.strictEqual(child.ledger.sequence, latest);
      assert.strictEqual(child.ledger.prev_hash, parent.ledger.hash);
    });
    await ctx.step('horizon', 'report a future ledger as missing', async () => {
      assert.strictEqual(await fetchLedger(horizon, latest + 1_000_000), null);
    });
  },
};

const coreConsistency: Scenario = {
  id: 'core-consistency',
  title: 'Horizon serves the same ledger that Stellar Core closed',
  requires: ['core', 'horizon'],
  async run(ctx) {
    const closed = await ctx.step('core', 'read the last closed ledger', async () => {
      const url = `${endpoint(ctx, 'core')}/info`;
      const { status, body } = await request(url, {}, ctx.config.timeouts.requestMs);
      assert.strictEqual(status, 200, `GET /info returned HTTP ${status}`);
      assert(body?.info?.ledger?.hash, 'Stellar Core reported no closed ledger');
      return body.info.ledger as { num: number; hash: string };
    });
    await ctx.step('horizon', 'find the same ledger in Horizon', async () => {
      const found = await poll(
        ctx,
        async () => (await fetchLedger(endpoint(ctx, 'horizon'), closed.num)) ?? undefined,
      );
      assert.strictEqual(found.ledger.hash, closed.hash);
    });
  },
};

const sorobanContract: Scenario = {
  id: 'soroban-contract',
  title: 'A Stellar Asset Contract can be deployed, invoked and inspected',
  requires: ['rpc', 'friendbot'],
  async run(ctx) {
    const url = endpoint(ctx, 'rpc');
    const { networkPassphrase, timeouts } = ctx.config;
    const issuer = ctx.account('issuer');
    const server = new rpc.Server(url, { allowHttp: true, timeout: timeouts.requestMs });
    const asset = new Asset(FIXTURES.assetCode, issuer.publicKey());
    const contract = new Contract(asset.contractId(networkPassphrase));

    const build = async (operation: xdr.Operation) =>
      new TransactionBuilder(await server.getAccount(issuer.publicKey()), {
        fee: BASE_FEE,
        networkPassphrase,
      })
        .addOperation(operation)
        .setTimeout(60)
        .build();

    const invoke = async (operation: xdr.Operation) => {
      const tx = await server.prepareTransaction(await build(operation));
      tx.sign(issuer);
      const sent = await server.sendTransaction(tx);
      assert.strictEqual(sent.status, 'PENDING', `sendTransaction returned ${sent.status}`);
      // Raw call: SDK 13 cannot decode the transaction metadata of Protocol 23+.
      const status = await poll(ctx, async () => {
        const params = { hash: sent.hash };
        const result = await rpcCall(url, 'getTransaction', params, timeouts.requestMs);
        return result.status === 'NOT_FOUND' ? undefined : (result.status as string);
      });
      assert.strictEqual(status, 'SUCCESS', `transaction ${sent.hash} ended as ${status}`);
    };

    const read = async (method: string, ...args: xdr.ScVal[]) => {
      const result = await server.simulateTransaction(await build(contract.call(method, ...args)));
      assert(!rpc.Api.isSimulationError(result), `simulating ${method} failed`);
      assert(result.result, `simulating ${method} returned no value`);
      return scValToNative(result.result.retval);
    };

    await ctx.step('rpc', 'inspect the RPC endpoint', async () => {
      const info = await inspectSoroban(url);
      assert.strictEqual(info.status, 'online', info.error);
      assert.strictEqual(info.health, 'healthy');
      assert.strictEqual(info.networkPassphrase, networkPassphrase);
    });
    await fund(ctx, issuer);
    await ctx.step('rpc', 'wait for the funded account', () =>
      poll(ctx, () =>
        server.getAccount(issuer.publicKey()).catch((err: Error) => {
          if (/not found/i.test(err.message)) return undefined;
          throw err;
        }),
      ),
    );
    await ctx.step('rpc', 'deploy the asset contract', () =>
      invoke(Operation.createStellarAssetContract({ asset })),
    );
    await ctx.step('rpc', 'mint tokens', () =>
      invoke(
        contract.call(
          'mint',
          contract.address().toScVal(),
          nativeToScVal(FIXTURES.mintAmount, { type: 'i128' }),
        ),
      ),
    );
    await ctx.step('rpc', 'read contract state by simulation', async () => {
      assert.strictEqual(await read('symbol'), FIXTURES.assetCode);
      assert.strictEqual(await read('decimals'), 7);
      assert.strictEqual(await read('balance', contract.address().toScVal()), FIXTURES.mintAmount);
    });
    await ctx.step('rpc', 'inspect the contract', async () => {
      const contractId = contract.contractId();
      const result = await inspectSorobanContract({ rpcUrl: url, contractId });
      assert.strictEqual(result.contractId, contractId);
      assert.strictEqual(result.instance.found, true, 'the contract instance was not found');
      // Asset contracts are built into the protocol and have no WASM code entry.
      assert.strictEqual(result.wasmHash, undefined);
    });
  },
};

export const SCENARIOS: readonly Scenario[] = [
  ledgerRetrieval,
  coreConsistency,
  accountInspection,
  transactionSubmission,
  sorobanContract,
];
