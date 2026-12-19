# Asset Issuer Authorization Flag Transition Inspector

```
stellar-api-inspector auth-flag-transitions <issuer> [-h <horizon-url>] \
  [-f <current-account.json>] [-p <previous-account.json>] [-j] [-o <path>]
```

Read-only. Explains an issuer account's authorization flags and, when an earlier saved account response is supplied, the flag transitions between the two observations.

- `<issuer>` — the issuer's `G...` account ID.
- `-f, --file` — inspect a saved Horizon account response instead of querying Horizon (offline).
- `-p, --previous` — a saved earlier account response to compare against the current one.

Live mode loads the account through the Horizon SDK. Offline mode needs no network access.

## Supported flags

| Flag | Meaning (protocol) |
|---|---|
| `auth_required` | Trustlines must be authorized by the issuer before holders can transact. |
| `auth_revocable` | The issuer can revoke trustline authorization on existing trustlines. |
| `auth_immutable` | Locks `auth_required`, `auth_revocable` and `auth_clawback_enabled`. |
| `auth_clawback_enabled` | The issuer can claw back balances. Requires `auth_revocable`. |

## Output

Both formats report:

- **Observed configuration** — the flag values read from the account response.
- **Comparison** (with `--previous`) — `added` and `removed` flags, unchanged flags, and per-flag transitions. Each transition shows the observed change and a separate **inferred** consequence.
- **Diagnostics** — each with a `code`, `severity` (`error`, `warning`, `info`) and `scope` (`current`, `previous`, `comparison`).
- **Metadata issues** — missing or malformed account fields, reported explicitly.

JSON output (`-j`) is wrapped as `{ "ok": true, "data": ... }`. `data` contains `issuer`, `source`, `current.accountId`, `current.flags`, `comparison`, `diagnostics`, `metadataIssues`, `status` and `scopeNote`.

Report `status` is `error` when any error diagnostic is present, `inconclusive` when flags or a comparison cannot be evaluated, `warning` when only warnings are present, and `ok` otherwise.

## Checks

**Current configuration**

- `CLAWBACK_REQUIRES_REVOCABLE` (error) — clawback is set without revocable authorization. The protocol does not allow this combination.
- `REVOCABLE_WITHOUT_REQUIRED` (warning) — revocable is set without required. The protocol allows it, but trustlines are not gated on approval.
- `ISSUER_MISMATCH` (error) — the response belongs to a different account than the one requested.
- `ACCOUNT_FLAGS_UNAVAILABLE` (error) — one or more flags are missing or not booleans.

**Transitions (with `--previous`)**

- `IMMUTABLE_CLEARED` (error) — `auth_immutable` was set and is no longer set. The protocol does not allow this.
- `FLAG_CHANGED_WHILE_IMMUTABLE` (error) — `auth_required`, `auth_revocable` or `auth_clawback_enabled` changed while the previous snapshot was immutable.
- `SNAPSHOT_ACCOUNT_MISMATCH` (error) — the two snapshots belong to different accounts. The comparison is marked `failed`.

A comparison is `inconclusive` when either snapshot lacks complete flags.

## Interpretation of transitions

Each transition reports what changed in the configuration. The inferred consequence describes what the change permits going forward. For example, enabling `auth_required` means new trustlines need approval, and it does not show which existing trustlines were authorized.

The inspector does not reconstruct historical trustline states. Trustline-level authorization is covered by the existing `issuer-auth-audit` command.

## Limitations

- Only the four account flags above are read. Signers and trustline states are not inspected.
- Clawback capability is reported as a flag transition only. Use `account-auth-clawback-audit` for capability analysis.
- Inferred consequences are not evidence of issuer intent.
- Snapshots are trusted as supplied. The inspector cannot verify when or from where a saved response was captured beyond the account ID and flag checks above.
