# Diagnostic Baseline and Regression Comparison (ISSUE-362)

Save the findings from a completed inspection as a versioned baseline, then compare later inspection results against it to automatically classify findings as new, resolved, unchanged, or modified.

---

## Commands

### Create a baseline

```
stellar-api-inspector baseline create <report> <output> [options]
```

Reads a JSON diagnostic report, normalizes volatile fields, and writes a baseline file.

| Option | Description |
|---|---|
| `--label <label>` | Override the auto-detected baseline label |
| `--scope <scope>` | Override the auto-detected inspection scope |
| `-j, --json` | Output summary as JSON |
| `-o, --output-summary <path>` | Save the creation summary to a file |

The output file must not already exist. The source report is never modified.

### Compare against a baseline

```
stellar-api-inspector baseline compare <baseline> <report> [options]
```

Loads a saved baseline and a new JSON report, classifies every finding, and reports the diff.

| Option | Description |
|---|---|
| `--fail-on <threshold>` | Exit code 1 when new or modified findings meet this severity: `error`, `warning`, `info`, `none` (default: `error`) |
| `-j, --json` | Output raw JSON |
| `-o, --output <path>` | Save output to file |

The baseline file is read-only during comparison — it is never modified.

---

## Examples

```bash
# Save a baseline from today's Horizon inspection
stellar-api-inspector horizon https://horizon.stellar.org --json > report.json
stellar-api-inspector baseline create report.json baseline.json

# After infrastructure changes, compare the new report
stellar-api-inspector horizon https://horizon.stellar.org --json > report-new.json
stellar-api-inspector baseline compare baseline.json report-new.json

# Fail CI when any new warning or error appears
stellar-api-inspector baseline compare baseline.json report-new.json --fail-on warning
```

---

## Baseline file format

Baseline files are JSON and versioned. The current schema version is `1`.

```jsonc
{
  "version": "1",
  "createdAt": "2024-07-01T12:00:00.000Z",
  "label": "horizon-inspection",
  "scope": "https://horizon.stellar.org",
  "findingCount": 3,
  "findings": [
    {
      "id": "a3f8c1d2e4b56789",
      "kind": "rate-limit",
      "scope": "https://horizon.stellar.org",
      "severity": "warning",
      "message": "Rate limit remaining is below 20% of quota.",
      "rawMessage": "Rate limit remaining is below 20% of quota."
    }
  ]
}
```

### Finding ID generation

Each finding's stable `id` is the first 16 hex characters of:

```
SHA-256( kind | scope | normalizedMessage )
```

Volatile tokens are stripped from the message before hashing:
- Unix millisecond timestamps (`\d{13}`)
- ISO-8601 dates
- Duration values (`NNms`)
- Ledger sequence references (`ledger #NNN`)
- Run IDs

This ensures identical findings produce the same ID across repeated inspections regardless of when they ran.

---

## Finding classifications

| Classification | Meaning |
|---|---|
| `new` | Present in the current report, absent from the baseline |
| `resolved` | Present in the baseline, absent from the current report |
| `unchanged` | Present in both with the same severity and normalized message |
| `modified` | Present in both but severity has changed |

---

## Supported report formats

The baseline engine accepts any JSON report that contains findings in one of these shapes:

- `{ findings: [...] }`
- `{ results: [...] }`
- `{ items: [...] }`
- `{ entries: [...] }`
- `{ ok: true, data: { findings: [...] } }` (standard JSON output envelope)
- Top-level array

Each finding should carry `kind` / `type` / `category`, `severity` / `level`, `scope` / `field` / `endpoint`, and `message` / `description`. Unknown fields are ignored; missing fields fall back to safe defaults.

---

## Regression exit behavior

By default, `baseline compare` exits with code `1` when any **new or modified** finding has severity `error`. Use `--fail-on` to change the threshold:

| `--fail-on` | Triggers on |
|---|---|
| `error` | New/modified errors only (default) |
| `warning` | New/modified warnings or errors |
| `info` | Any new/modified finding |
| `none` | Never exits non-zero for regressions |

Exit code `2` is used when the baseline and report are incompatible (schema version mismatch).

---

## Limitations

- Comparison is based on normalized finding messages. Layout changes in diagnostic text may affect matching.
- Findings without a recognized kind, scope, or message field fall back to best-effort extraction and may not match across report versions.
- Volatile field normalization strips timestamps, durations, and ledger sequences. Genuine changes in those values are not tracked.
- Scope compatibility is advisory. Inspections of different endpoints can be compared, but a warning is emitted.
- The baseline engine compares diagnostic findings only. It does not compare raw ledger states, transaction envelopes, or Soroban storage snapshots.
