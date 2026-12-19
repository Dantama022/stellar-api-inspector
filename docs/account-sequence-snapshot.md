# Account Sequence Ledger Reference Inspector

```
stellar-api-inspector sequence-snapshot <account> [-h <horizon-url>] \
  [-f <current-account.json>] [-p <previous-account.json>] [-j] [-o <path>]
```

Read-only. Explains an account's sequence number together with the ledger reference Horizon reports for it, and, when an earlier saved account response is supplied, compares the two snapshots.

- `<account>` — the account's `G...` account ID.
- `-f, --file` — inspect a saved Horizon account response instead of querying Horizon (offline).
- `-p, --previous` — a saved earlier account response of the same account to compare against.

Live mode loads the account through the Horizon SDK. Offline mode needs no network access. Both modes use the same parser, so equivalent responses produce the same snapshot values.

## Fields read

| Field | Meaning | Missing or malformed |
|---|---|---|
| `id` / `account_id` | The account the response describes. | Reported in metadata issues. |
| `sequence` | The account's sequence number as a decimal string (signed 64-bit range). | Reported as unavailable. No value is guessed. |
| `sequence_ledger` | The ledger in which Horizon reports the sequence was last changed (unsigned 32-bit, starting at 1). | Reported as unavailable. |
| `sequence_time` | Close time of `sequence_ledger`, shown as ISO-8601. | Reported as unavailable. |

## Output

Both formats report:

- **Current snapshot** — account ID, source, sequence, and ledger reference. Absent ledger values are shown as `unavailable (not in response)`, never as a number.
- **Previous snapshot** (with `--previous`) — the same fields for the saved response.
- **Comparison** (with `--previous`) — `increased`, `decreased`, `unchanged`, `inconclusive` (a sequence is missing), or `failed` (the snapshots belong to different accounts). It also shows the observed difference and whether the ledger reference could be checked.
- **Diagnostics** — each with a `code`, `severity` (`error`, `warning`, `info`) and `scope` (`current`, `previous`, `comparison`).
- **Metadata issues** — missing or malformed fields, reported explicitly.

JSON output (`-j`) is wrapped as `{ "ok": true, "data": ... }`. `data` contains `accountId`, `source`, `horizonUrl`, `generatedAt`, `current`, `previous`, `comparison`, `diagnostics`, `metadataIssues`, `status` and `scopeNote`. Each snapshot carries its own `source`, so the origin of every value is explicit.

Report `status` is `error` when any error diagnostic is present, `inconclusive` when the current sequence or the comparison cannot be evaluated, `warning` when only warnings are present, and `ok` otherwise.

## Checks

**Current and previous snapshots**

- `ACCOUNT_ID_MISMATCH` (error) — the current response belongs to a different account than the one requested.
- `SEQUENCE_UNAVAILABLE` (error for current, warning for previous) — the sequence is missing or malformed.
- `LEDGER_REFERENCE_UNAVAILABLE` (warning) — `sequence_ledger` is missing or malformed, so the ledger in which the sequence was observed is unconfirmed.

**Comparison (with `--previous`)**

- `SNAPSHOT_ACCOUNT_MISMATCH` (error) — the two snapshots belong to different accounts. The comparison is `failed`.
- `SEQUENCE_DECREASED` (error) — the current sequence is lower than the previous one. Protocol rules do not allow this within one account history.
- `LEDGER_REFERENCE_REGRESSED` (error) — the current `sequence_ledger` is earlier than the previous one.
- `LEDGER_REFERENCE_CHANGED_WITHOUT_SEQUENCE_CHANGE` (warning) — the sequence is unchanged but `sequence_ledger` differs.
- `LEDGER_REFERENCE_NOT_ADVANCED` (warning) — the sequence changed but `sequence_ledger` did not move forward.

A comparison is `inconclusive` when either snapshot lacks a usable sequence.

## Interpretation rules

- **The difference is arithmetic, not a count.** `observedDifference` is current minus previous. It is not a number of transactions. One change may reflect one or more transactions, or a bump-sequence operation. The command cannot attribute a change to any of them.
- **The ledger reference is a last-change marker.** `sequence_ledger` is the ledger in which Horizon reports the sequence last changed. It is not the ledger of any pending or submitted transaction.
- **Unavailable is not zero.** A missing ledger reference is shown as unavailable and is never filled in.
- **Snapshots are trusted as supplied.** Consistency checks catch ordering and account mismatches, but they cannot verify when or from where a saved response was captured.

## Limitations

- Only the committed account state from the response is inspected. Pending transactions and the transaction queue are not analysed.
- Sequence gaps, pending transaction queues and transaction readiness are not evaluated. Use `sequence-audit` for readiness checks.
- No historical account states are reconstructed from Horizon. Two snapshots are compared as observed.
- Live mode depends on the SDK returning `sequence_ledger` and `sequence_time` on the account response. When it does not, both values are reported as unavailable.
