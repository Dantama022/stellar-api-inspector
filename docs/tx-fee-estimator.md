# Stellar Network Transaction Fee Estimator

The `estimate-tx-fee` command estimates minimum and observed fee requirements for classic, fee-bump, and Soroban transaction envelopes without submitting transactions or modifying network state.

## Usage

```bash
# Classic transaction (offline, explicit base fee)
stellar-api-inspector estimate-tx-fee "<ENVELOPE_XDR>" --base-fee 100

# Classic transaction with read-only Horizon /fee_stats
stellar-api-inspector estimate-tx-fee "<ENVELOPE_XDR>" --horizon-url https://horizon-testnet.stellar.org

# Soroban transaction with simulateTransaction JSON
stellar-api-inspector estimate-tx-fee "<SOROBAN_XDR>" --simulation ./sim.json --base-fee 100 --json

# Compare multiple envelopes (or @file.xdr paths)
stellar-api-inspector estimate-tx-fee "<TX_1_XDR>" "<TX_2_XDR>" --base-fee 100
```

## Rules & Limitations

- **Classic & Fee-Bump:** Minimum fee = `baseFeePerOperation * operationCount` (`innerOperationCount + 1` for CAP-0015 fee-bump transactions). Precedence: `--base-fee` > Horizon `last_ledger_base_fee` > `--assume-base-fee` > protocol default (`100` stroops).
- **Soroban:** Uses a dedicated **inclusion fee + resource fee** path sourced from `simulateTransaction.minResourceFee` (or embedded `SorobanTransactionData.resourceFee`). Missing/failed simulation sets `status: "incomplete"` with explicit `missingInputs`; `restorePreamble` fees are reported separately.
- **Observed Stats:** Horizon `/fee_stats` values are separated under `observedNetworkConditions` (`classification: "historical_observation_not_guaranteed"`). Unavailable or malformed stats degrade gracefully.
- **Units & Guarantees:** All fees are reported in exact integer `stroops` and 7-decimal `xlm`. Estimates never guarantee transaction inclusion or predict future network fees.
