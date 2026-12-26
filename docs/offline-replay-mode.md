# Offline Diagnostic Replay Mode (ISSUE-360)

Replay mode lets you re-run supported inspection workflows against previously captured API responses without contacting any live Stellar service. This is useful for:

- Reproducing issues that are no longer observable on the live network.
- Running diagnostics in environments with no network access.
- Verifying that an analysis produces the same result across multiple runs.

---

## Manifest format

A replay dataset is a single JSON file called a **manifest**. The current schema version is `1`.

```jsonc
{
  "version": "1",
  "name": "My captured dataset",
  "createdAt": "2024-07-01T12:00:00Z",
  "redacted": false,
  "supportedCommands": [
    "replay-horizon-health",
    "replay-soroban-health"
  ],
  "fixtures": [
    {
      "kind": "horizon",
      "path": "/",
      "method": "GET",
      "httpStatus": 200,
      "capturedAt": "2024-07-01T11:59:00Z",
      "bodyDigest": "<sha256-hex-of-JSON.stringify(body)>",
      "body": {
        "network_passphrase": "Public Global Stellar Network ; September 2015",
        "horizon_version": "2.28.0",
        "core_version": "v19.10.0",
        "history_latest_ledger": 50000000,
        "core_latest_ledger": 50000000,
        "protocol_version": 20
      }
    },
    {
      "kind": "soroban",
      "method": "getHealth",
      "isError": false,
      "capturedAt": "2024-07-01T11:59:05Z",
      "result": { "status": "healthy" }
    }
  ]
}
```

### Top-level fields

| Field | Type | Required | Description |
|---|---|---|---|
| `version` | `"1"` | ✓ | Schema version. Must be `"1"`. |
| `name` | string | | Human-readable dataset name. |
| `createdAt` | ISO-8601 string | | When this manifest was created. |
| `redacted` | boolean | | `true` when any fixtures have been redacted. |
| `supportedCommands` | string[] | | Commands valid for this dataset. If omitted, all commands are allowed. |
| `fixtures` | array | ✓ | Ordered list of fixtures. |

### Horizon fixture fields

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | `"horizon"` | ✓ | Fixture discriminator. |
| `path` | string | ✓ | URL path relative to the Horizon base URL. Must start with `/`. |
| `method` | string | | HTTP method (default `"GET"`). |
| `queryParams` | object | | Query parameters as a string→string map. |
| `httpStatus` | number | ✓ | Original HTTP response status code. |
| `body` | any JSON | | Original response body. |
| `capturedAt` | ISO-8601 string | | When the exchange was captured. |
| `bodyDigest` | string | | SHA-256 hex digest of `JSON.stringify(body)`. Verified on load when present. |
| `note` | string | | Free-form annotation. |

### Soroban RPC fixture fields

| Field | Type | Required | Description |
|---|---|---|---|
| `kind` | `"soroban"` | ✓ | Fixture discriminator. |
| `method` | string | ✓ | JSON-RPC method name, e.g. `"getHealth"`. |
| `params` | any JSON | | Request params as sent. Used for exact matching. |
| `isError` | boolean | ✓ | Whether the original response was a JSON-RPC error. |
| `result` | any JSON | | RPC result value (when `isError` is `false`). |
| `error` | object | | RPC error object `{ code, message, data? }` (when `isError` is `true`). |
| `capturedAt` | ISO-8601 string | | When the exchange was captured. |
| `bodyDigest` | string | | SHA-256 hex digest of `JSON.stringify(result ?? error)`. |
| `note` | string | | Free-form annotation. |

---

## CLI reference

### Verify a manifest

```
stellar-api-inspector replay verify <manifest>
```

Checks the manifest is valid JSON, confirms the schema version, validates all fixtures structurally, and verifies `bodyDigest` values where present. Exits `1` if any integrity check fails.

Options: `-j, --json` · `-o, --output <path>`

### Run a replay command

```
stellar-api-inspector replay run <manifest> <command>
```

Loads the manifest, then executes `command` against the captured fixtures. No live network requests are made. Output is prefixed with a `⏮ REPLAYED DIAGNOSTIC DATA` banner so it can never be mistaken for live observations.

Options: `-j, --json` · `-o, --output <path>`

### List supported commands

```
stellar-api-inspector replay list-commands
```

Prints all built-in replay command names.

---

## Supported replay commands

| Command | Fixtures consumed |
|---|---|
| `replay-horizon-health` | Horizon `GET /` |
| `replay-horizon-fee-stats` | Horizon `GET /fee_stats` |
| `replay-horizon-ledger` | Horizon `GET /ledgers` |
| `replay-soroban-health` | Soroban `getHealth` |
| `replay-soroban-network` | Soroban `getNetwork` |
| `replay-soroban-latest-ledger` | Soroban `getLatestLedger` |

---

## Request matching

Fixtures are matched in the order they appear in `fixtures`. For each incoming request:

1. All fixtures of the matching `kind` are scored.
2. A Horizon fixture scores 2 for an exact path+method+queryParams match, 1 for a path+method match without query constraints, and 0 for any mismatch.
3. A Soroban fixture scores 2 for an exact method+params match, 1 for a method-only match, and 0 for a method mismatch.
4. The highest-scoring fixture is selected. When multiple calls use the same key, they consume matching fixtures in manifest order.

**Missing fixture** — if no fixture matches, the command fails immediately with a `ReplayMissingFixtureError`. Replay mode never falls back to a live request.

**Ambiguous fixture** — if two fixtures are equally scored and all candidates have been exhausted, the command fails with a `ReplayAmbiguousFixtureError`. Add `queryParams` or `params` to the fixture to disambiguate.

---

## Integrity verification

Add a `bodyDigest` field to any fixture to enable tamper detection. The value must be the SHA-256 hex digest of `JSON.stringify(body)` (Horizon) or `JSON.stringify(result ?? error)` (Soroban). The loader computes the digest and rejects the manifest if they differ.

To compute a digest in Node.js:

```js
const crypto = require('crypto');
const digest = crypto.createHash('sha256')
  .update(JSON.stringify(body))
  .digest('hex');
```

---

## Sensitive data

If a captured dataset contains sensitive values (account secret keys, authentication tokens, etc.), set `"redacted": true` in the manifest and replace the sensitive values with `"[REDACTED]"` before distributing. The replay banner will display a warning when `redacted` is true.

---

## Limitations

- Replay mode is offline-only. It cannot refresh stale fixtures or fill gaps in a dataset.
- Only the commands listed in [Supported replay commands](#supported-replay-commands) can run in replay mode. Invoking any other command with a replay manifest fails clearly.
- `bodyDigest` verification uses `JSON.stringify` ordering, which is insertion-order. If you re-serialize the fixture body externally, key ordering must match.
- Replay does not validate response payloads against the Soroban or Horizon protocol specifications; it only returns what was captured.
- This feature replays captured API interactions. It does not replace the [Soroban RPC recorder](./soroban-rpc-recorder.md) or offline XDR inspectors.
