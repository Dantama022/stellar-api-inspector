# Soroban Contract Invocation Cost Regression Testing (ISSUE-384)

Records Soroban contract invocation resource metrics via simulation and compares them against saved baselines to detect cost regressions across contract builds or application revisions.

No transactions are submitted. All measurements come from `simulateTransaction`.

---

## Commands

### Run scenarios and save a baseline

```
stellar-api-inspector soroban-bench run <scenarios> <rpc-url> <output> [options]
```

| Argument | Description |
|---|---|
| `scenarios` | JSON file containing an array of benchmark scenario objects |
| `rpc-url` | Soroban RPC endpoint URL |
| `output` | Path to write the benchmark baseline file (must not already exist) |

| Option | Description |
|---|---|
| `--build-id <id>` | Build ID or git revision to associate with this baseline |
| `-j, --json` | Output summary as JSON |
| `-o, --output-summary <path>` | Save run summary separately |

### Compare against a baseline

```
stellar-api-inspector soroban-bench compare <baseline> <current> [options]
```

| Argument | Description |
|---|---|
| `baseline` | Previously saved benchmark file |
| `current` | New benchmark file to compare |

| Option | Description |
|---|---|
| `--threshold <pct>` | Default regression threshold as % increase (default: `10`) |
| `--cpu-threshold <pct>` | Override threshold for `cpuInstructions` |
| `--fee-threshold <pct>` | Override threshold for `minResourceFee` |
| `-j, --json` | Output raw JSON |
| `-o, --output <path>` | Save output to file |

Exits with code `1` when regressions are detected, `2` when files are incompatible.

---

## Examples

```bash
# Run scenarios against testnet and save baseline
stellar-api-inspector soroban-bench run scenarios.json \
  https://soroban-testnet.stellar.org baseline-v1.json --build-id "v1.0.0"

# After a contract update, run again
stellar-api-inspector soroban-bench run scenarios.json \
  https://soroban-testnet.stellar.org current.json --build-id "v1.1.0"

# Compare — fail if CPU instructions increased by more than 5%
stellar-api-inspector soroban-bench compare baseline-v1.json current.json \
  --cpu-threshold 5

# CI-friendly JSON output
stellar-api-inspector soroban-bench compare baseline-v1.json current.json --json
```

---

## Scenarios file format

A JSON array of scenario objects:

```jsonc
[
  {
    "name": "transfer_tokens",
    "contractId": "CAABC...XYZ",
    "envelopeXdr": "<base64-encoded transaction envelope XDR>",
    "description": "Transfer 100 tokens between two accounts"
  },
  {
    "name": "mint_nft",
    "contractId": "CABCD...XYZ",
    "envelopeXdr": "<base64-encoded transaction envelope XDR>"
  }
]
```

| Field | Required | Description |
|---|---|---|
| `name` | ✓ | Unique scenario name used to match results across runs |
| `contractId` | ✓ | Contract ID (`C…` strkey) |
| `envelopeXdr` | ✓ | Transaction envelope XDR (base64) to simulate |
| `description` | | Free-form description |

---

## Baseline file format

```jsonc
{
  "version": "1",
  "createdAt": "2024-07-01T12:00:00.000Z",
  "buildId": "v1.0.0",
  "rpcUrl": "https://soroban-testnet.stellar.org",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "protocolVersion": 21,
  "latestLedger": 1234567,
  "results": [
    {
      "scenarioName": "transfer_tokens",
      "contractId": "CAABC...XYZ",
      "status": "success",
      "resources": {
        "cpuInstructions": 1500000,
        "memoryBytes": 65536,
        "minResourceFee": 12345
      },
      "latestLedger": 1234567,
      "latencyMs": 210,
      "simulatedAt": "2024-07-01T12:00:01.000Z"
    }
  ]
}
```

---

## Tracked resource metrics

| Metric | Description |
|---|---|
| `cpuInstructions` | CPU instructions consumed by the contract |
| `memoryBytes` | Memory bytes consumed |
| `ledgerReads` | Number of ledger entries read (footprint read-only entries) |
| `ledgerWrites` | Number of ledger entries written (footprint read-write entries) |
| `readBytes` | Total bytes read from ledger |
| `writeBytes` | Total bytes written to ledger |
| `minResourceFee` | Minimum resource fee in stroops |

Metrics not reported by the RPC are recorded as absent and never treated as zero.

---

## Regression classification

A metric is classified as a **regression** when:

```
(current - baseline) / baseline * 100 > threshold
```

The default threshold is **10%**. Use `--threshold` or per-metric flags to adjust.

| Classification | Meaning |
|---|---|
| `regression` | Metric increased beyond the threshold |
| `improvement` | Metric decreased |
| `unchanged` | Metric is within the threshold |
| `missing` | Metric was not available in one or both runs |

---

## Limitations

- Soroban simulation resource measurements may vary with network state, ledger size, and RPC implementation version.
- CPU instruction counts are deterministic for a given contract binary and inputs, but memory and fee estimates can differ across protocol versions.
- Benchmark execution is simulation-only; no transactions are submitted or ledger state modified.
- Missing resource metrics are reported but never treated as zero.
- Comparisons across different network passphrases or protocol versions produce a context mismatch warning.
