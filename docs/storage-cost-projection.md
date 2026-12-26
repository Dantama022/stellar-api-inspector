# Soroban Storage Cost Projection

Estimates the future rent of keeping Soroban contract storage alive. Results are **estimates based on stated assumptions**, not network charges or guaranteed fees.

The command is read-only. It calls `getLedgerEntries`, plus `simulateTransaction` if you pass `--simulate`. It never submits transactions, extends TTLs, or modifies storage.

## Usage

```bash
# Contract instance entry, live network settings
stellar-api-inspector storage-cost-projection <contractId> --rpc <url>

# Specific data entries, or the footprint of a simulated transaction
stellar-api-inspector storage-cost-projection --keys <key1,key2> --rpc <url>
stellar-api-inspector storage-cost-projection --simulate <envelopeXdr> --rpc <url>

# Offline, from a file
stellar-api-inspector storage-cost-projection --input projection.json --format csv -o out.csv
```

The command can also be run on its own from a checkout:

```bash
npx ts-node src/cli/commands/storage-cost-projection.ts storage-cost-projection --help
```

RPC cannot list a contract's storage, so data entries must be named with `--keys`, `--simulate`, or `--input`. `ledger-key-build` creates keys.

Command-line flags override the matching values under `assumptions` in the input file. Scenarios in the file keep their own overrides.

## Input schema (version 1.0)

```json
{
  "schemaVersion": "1.0",
  "observedAtLedger": 1000000,
  "entries": [
    { "id": "balances", "durability": "persistent", "sizeBytes": 1024, "liveUntilLedger": 1200000 },
    { "id": "nonce", "durability": "temporary", "sizeBytes": 200, "liveUntilLedger": 1010000 }
  ],
  "networkParameters": {
    "rentFeePer1Kb": 1000,
    "persistentRentRateDenominator": 1215,
    "temporaryRentRateDenominator": 2430,
    "feeWriteLedgerEntry": 1250,
    "feeWrite1Kb": 437
  },
  "assumptions": { "horizonLedgers": 1555200, "intervalLedgers": 518400 },
  "scenarios": [
    { "name": "steady" },
    { "name": "growing", "growth": { "persistent": { "entryGrowthPercentPerInterval": 10 } } },
    { "name": "let-expire", "extension": { "persistent": { "strategy": "none" } } }
  ]
}
```

The fee values above are examples. Unknown fields are rejected.

- **Entries** may carry a `keyXdr`, which decides durability and is re-read when `--rpc` is given. `sizeBytes` is the size of the full `LedgerEntry` XDR.
- **Network parameters** also include `minPersistentTtlLedgers`, `minTemporaryTtlLedgers`, `maxEntryTtlLedgers`, and `maxEntrySizeBytes`. Values you supply take precedence over live ones and are marked `supplied`.
- **Scenarios** inherit from `assumptions` and override `extension` and `growth`. Without any, a single `baseline` scenario is projected.
- The `input` block of a JSON report is itself a valid input file, so a projection can be repeated offline.

### Assumption defaults

| Assumption | Default |
| --- | --- |
| Horizon / interval | 90 days / 30 days |
| Ledger close time | 5 seconds |
| Persistent strategy | `extend` |
| Temporary strategy | `none` (let expire) |
| Extension | to 30 days of TTL, when 7 days remain |
| Growth | none |

## Model

Ledger sequence numbers are the unit of time. The projection starts at the ledger after the observation.

In each interval:

1. Live entries grow by the assumed percentage. Growth pays rent for the TTL the entry already holds.
2. Assumed new entries are created with `initialTtlLedgers`, or the network minimum TTL.
3. Entries are extended whenever their remaining TTL falls to the threshold, or expire.

An entry is live through its `liveUntilLedger`. After that:

- **Persistent** entries become `archived`. They stop accruing rent and must be restored before use.
- **Temporary** entries are `removed` permanently.

Rent follows `soroban-env-host` `fees.rs` for Protocol 23 and later:

```
rent = ceil(sizeBytes * rentFeePer1Kb * ledgers / (1024 * rentRateDenominator))
ttl write fee = feeWriteLedgerEntry + ceil(48 * feeWrite1Kb / 1024)
```

`rentFeePer1Kb` is not a stored setting. It is derived from the network's average Soroban state size and rent settings.

## Output

- **Observed** data (`observed`, `observedLiveUntilLedger`, `observedSizeBytes`) is kept apart from `projected…` and `estimated…` values.
- **Costs** are stroop strings. `null` (or an empty CSV cell) means the cost could not be priced; it never means zero.
- **Cost status** is `complete`, `partial` (the total is a lower bound), or `unavailable`.
- **CSV** is one table. `record_type` identifies the row and `basis` says whether it was observed, supplied, assumed, or projected. It includes all assumptions and input measurements.

## Limitations

- Fee parameters are held constant. Validators can change them, and the rent rate moves with total Soroban state size.
- Inclusion fees, CPU, bandwidth, ledger reads, and the write fee for the entry data itself are excluded.
- Each extension is priced as a separate change made exactly at its trigger ledger.
- Contract code entries are not modelled, because their rent uses an in-memory size that RPC does not report.
- Restoring archived entries is not costed.
- On networks older than Protocol 23, fee parameters are reported as unavailable.
