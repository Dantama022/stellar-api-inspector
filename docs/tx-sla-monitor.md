# Transaction SLA Monitoring

```
stellar-api-inspector tx-sla-monitor --config <file> --observations <file>
  [-h <horizon>] [--window-start <time> --window-end <time>] [--as-of <time>]
  [--format text|json|prometheus] [--json] [-o <file>]
```

Read-only. Compares transaction processing with objectives you define for each workflow. Without
`--horizon`, only the observations file is used and no request is made. With it, every hash is
looked up to retrieve its inclusion time and result. No transaction is submitted, signed or changed.

## Configuration

```json
{
  "schemaVersion": 1,
  "window": { "durationMs": 3600000 },
  "defaults": {
    "failureRatio": { "maxRatio": 0.02, "minSamples": 20 },
    "unresolvedAge": { "maxMs": 60000 }
  },
  "workflows": [
    {
      "id": "payments",
      "objectives": {
        "inclusionDuration": { "maxMs": 10000, "targetPercent": 99, "minSamples": 20 }
      }
    },
    {
      "id": "settlement",
      "window": { "start": "2026-01-01T00:00:00Z", "end": "2026-01-02T00:00:00Z" },
      "objectives": {
        "inclusionDuration": { "maxMs": 60000, "targetPercent": 95 },
        "failureRatio": null
      }
    }
  ]
}
```

- `window` is either rolling (`durationMs`, ending at the evaluation time) or fixed (`start`
  inclusive, `end` exclusive). A workflow's window replaces the shared one. One is required.
- Workflows inherit `defaults`. Redefining an objective replaces it whole; `null` disables it.
- `minSamples` defaults to 1 and `unresolvedAge.maxCount` to 0.
- Unknown fields are rejected, so a misspelled objective cannot be silently ignored.

## Observations

```json
{
  "schemaVersion": 1,
  "coverage": { "start": "2026-01-01T00:00:00Z", "end": "2026-01-02T00:00:00Z" },
  "observations": [
    { "workflow": "payments", "hash": "<64 hex>", "submittedAt": "2026-01-01T10:00:00.250Z" },
    { "workflow": "payments", "id": "order-7", "submittedAt": "2026-01-01T10:00:00Z",
      "includedAt": "2026-01-01T10:00:06Z", "outcome": "succeeded" },
    { "workflow": "payments", "id": "order-8", "submittedAt": "2026-01-01T10:01:00Z",
      "outcome": "pending", "observedAt": "2026-01-01T10:05:00Z" }
  ]
}
```

- Each record needs `workflow` and a `hash` or `id`. Everything else is optional.
- `outcome` is `succeeded`, `failed`, `rejected` (refused at submission, so never on a ledger) or
  `pending` (needs `observedAt`, the time you last checked).
- `coverage` states when your application was recording every submission.
- Records with the same workflow and hash (or id, when there is no hash) are combined. A final
  outcome supersedes `pending`. Fields that disagree are treated as unavailable.

## Evidence

Each measurement keeps its sources apart: `submission.source` is always `local`;
`inclusion.source` and `outcomeSource` are `network` (read from Horizon in this run) or `supplied`
(from your file). Network evidence replaces supplied evidence, and disagreements are listed in
`findings`.

## Results

| Objective | Sample | Compliant when |
| --- | --- | --- |
| `inclusion_duration` | Transactions in the window with both timestamps | Included within `maxMs` |
| `failure_ratio` | Transactions in the window with a known outcome | Succeeded |
| `unresolved_age` | All supplied transactions whose state is established | Not unresolved past `maxMs` |

A transaction belongs to a window by its submission time, or its inclusion time if there is no
usable submission time. `unresolved_age` ignores the window start so that old stuck transactions
are still found. Both `failed` and `rejected` count as failures and are also reported separately.

| Status | Meaning |
| --- | --- |
| `violated` | The objective is missed even if every unavailable measurement had complied |
| `met` | The objective holds even if every unavailable measurement had not complied |
| `inconclusive` | Anything else, with the reasons listed |

A windowed objective is also inconclusive with an empty sample, a sample below `minSamples`, or an
incomplete window (one that `coverage` does not span, or that ends after the evaluation time).
Without `coverage`, completeness is `unknown`: the supplied sample is judged, and the report says so.

Every result includes its measurement period, sample size and number of unavailable measurements.
`compliancePercent` covers measured transactions only, so read it together with those numbers.

## Unresolved transactions

A transaction counts as unresolved only up to the time the evidence reaches: `observedAt` for a
supplied `pending` record, or the latest ledger Horizon has ingested when it answers "not found".
"Not found" is ignored if the transaction may predate the ledgers the endpoint retains, or if that
range cannot be established.

## Monitoring systems

- `--format json` prints `{ "ok": true, "data": { ... } }`, or `{ "ok": false, "error", "code" }`.
- `--format prometheus` prints gauges prefixed `stellar_tx_sla_`. Values that could not be measured
  are omitted instead of being reported as zero.
- Exit codes: `0` no violation (this includes `inconclusive`), `1` monitoring could not run, `2` at
  least one objective is violated.

## Limits

- Stellar does not guarantee a confirmation time. Objectives are your own targets.
- Submission times depend on your clock, and ledger close times have one-second resolution. An
  inclusion less than one second before submission is reported as 0 ms; a larger reversal makes the
  duration unavailable.
- Horizon is a single view of history. It can lag, have gaps or serve another network, and a gap
  inside its retained range cannot be detected.
- A transaction whose time bounds have expired still counts as unresolved until your application
  records it as `rejected`.
- Transactions missing from the observations file are not discovered.
