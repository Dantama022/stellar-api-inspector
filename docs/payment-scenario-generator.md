# Payment Integration Test Scenario Generator (ISSUE-403)

Generates repeatable test scenarios for Stellar payment workflows from a
configuration file and a seed. Output is a JSON fixture that automated tests can
load directly.

Generation is offline. It never creates or funds accounts, signs, or submits
payments.

## Usage

```bash
# Print a summary
stellar-api-inspector payment-scenarios generate --config scenarios.json

# Write the JSON fixture (same seed + config => byte-identical file)
stellar-api-inspector payment-scenarios generate --config scenarios.json --output payment-fixtures.json

# Override the seed without editing the config
stellar-api-inspector payment-scenarios generate --config scenarios.json --seed 2024 --json

# Validate a fixture against the schema
stellar-api-inspector payment-scenarios validate --fixture payment-fixtures.json

# Optional, explicit, read-only check of ledger assumptions on a test network
stellar-api-inspector payment-scenarios check-network --fixture payment-fixtures.json \
  --horizon https://horizon-testnet.stellar.org
```

## Configuration

```json
{
  "seed": 42,
  "count": 3,
  "sources": ["GSOURCE..."],
  "destinations": ["GDEST...", "MDEST..."],
  "assets": [
    "native",
    { "code": "USDC", "issuer": "GISSUER...", "trustline": "present", "limit": "1000" },
    { "code": "EURT", "issuer": "GISSUER...", "trustline": "missing" }
  ],
  "memoTypes": ["none", "text", "id", "hash", "return"],
  "amount": { "min": "1", "max": "1000" },
  "categories": ["valid", "boundary", "invalid"],
  "expectations": {
    "native-max-amount": { "outcome": "failure", "resultCode": "op_underfunded" }
  }
}
```

| Field          | Required | Default            | Notes                                                    |
| -------------- | -------- | ------------------ | -------------------------------------------------------- |
| `seed`         | yes      |                    | Number or string. Same seed + config ⇒ same scenarios.  |
| `count`        | no       | `3`                | Random scenarios per asset (1–1000).                     |
| `sources`      | yes      |                    | G... account IDs.                                        |
| `destinations` | yes      |                    | G... or M... account IDs.                                |
| `assets`       | no       | `["native"]`       | `trustline`: `present` (default), `missing`, `unauthorized`. |
| `memoTypes`    | no       | all five           | Memo types used for random scenarios and memo boundaries. |
| `amount`       | no       | `1`–`1000`         | Range for random amounts, at most 7 decimals.            |
| `categories`   | no       | all three          | Restrict output to some categories.                      |
| `expectations` | no       |                    | Override the expected network outcome by rule id.        |

Invalid configuration is reported with one message per problem and exit code `1`.

## Generation rules

| Category   | Rules                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------- |
| `valid`    | `payment-native`, `payment-issued-<code>-trustline-present`                               |
| `boundary` | `<asset>-min-amount` (1 stroop), `<asset>-max-amount` (int64), `<asset>-at-trustline-limit`, `<asset>-above-trustline-limit`, `memo-text-max-length` (28 bytes), `memo-id-max` (uint64), `memo-hash-32-bytes` |
| `invalid`  | `payment-issued-<code>-trustline-missing` / `-unauthorized`, `zero-amount`, `negative-amount`, `excess-precision`, `amount-overflow`, `malformed-destination`, `missing-destination`, `memo-text-too-long`, `memo-id-overflow`, `asset-code-too-long` |

Scenario ids are `<rule>-<nnn>`; random values (source, destination, amount, memo)
come from a seeded PRNG.

## Scenario fields

```json
{
  "id": "payment-issued-eurt-trustline-missing-001",
  "category": "invalid",
  "rule": "payment-issued-eurt-trustline-missing",
  "description": "EURT payment with a missing destination",
  "payment": { "source": "G...", "destination": "G...", "asset": { "type": "issued", "code": "EURT", "issuer": "G..." }, "amount": "42.0000000", "memo": { "type": "id", "value": "123" } },
  "local": { "valid": true },
  "expected": { "outcome": "failure", "resultCode": "op_no_trust", "basis": "configured-expectation" },
  "assumptions": ["source account exists with sufficient balance above reserve", "destination account exists", "destination trustline for EURT is missing"]
}
```

- `local` is computed during generation by building the payment operation and
  memo with the SDK (memos are XDR-encoded; id memos are range-checked). It is
  deterministic and offline.
- `expected` is a **configured expectation** of the network result, derived from
  the configuration and the listed `assumptions`. It is not a guaranteed network
  result. It is `null` when the payment cannot be built locally.
- The fixture contains no timestamp; `configHash` is a SHA-256 of the canonical
  configuration, so a fixture can be traced back to its input.

## Network check

`check-network` is opt-in and requires `--horizon`. It performs read-only
`GET /accounts/{id}` lookups for each locally valid scenario and records, per
scenario, `destinationExists`, the observed `trustline` state and whether the
scenario's ledger `assumptions` hold, tagged `basis: "observed-ledger-state"`.
Public-network Horizon hosts and the public network passphrase are refused. The
exit code is `1` when any assumption does not hold.

## Limitations

- Source balances, reserves, signer weights and fees are not modelled; they are
  listed as assumptions.
- Expected result codes follow stellar-core's evaluation order for simple
  payments (destination trustline before source balance) but are not verified by
  execution.
- Path payments, claimable balances and Soroban token transfers are not generated.
