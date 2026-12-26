# 🔍 Stellar API Inspector

[![CI Status](https://github.com/your-org/stellar-api-inspector/actions/workflows/ci.yml/badge.svg)](https://github.com/your-org/stellar-api-inspector/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A command-line inspection and health-checking tool for Stellar Horizon and Soroban RPC endpoints. Validate network synchronization, track rate limits, audit account signers/balances, and diagnose performance bottlenecks.

## Features

- **🌐 Horizon Inspection**: Connect to any Horizon endpoint and retrieve synchronization status, fee statistics, network protocol, and ledger ranges.
- **⚡ Soroban RPC Health**: Retrieve health details, transaction submission state, latest ledger information, and network parameters.
- **🔧 Soroban RPC Capabilities**: Inspect supported RPC methods, endpoint capabilities, and compatibility information.
- **🔎 Soroban Transaction Inspection**: Inspect execution status, contract events, diagnostic events, resource usage, and fee breakdown for any submitted Soroban transaction.
- **🧬 Soroban Contract Inspection**: Retrieve contract instance metadata, WASM code hash, ledger footprint, storage counts, and TTL expiration warnings.
- **📜 Transaction Operation Analysis**: Fetch any Stellar transaction from Horizon and decode each operation into human-readable descriptions, with asset movement summaries and JSON output.
- **🧾 Sponsorship Audit**: Inspect an account's sponsorship counters and sponsored trustline/signer metadata.
- **🛡️ Account Auditor**: Detailed structural audits of accounts: analyze thresholds, verify signer weights (multi-sig checks), inspect asset balances, and detect trustline authorization/limit risks.
- **💧 Liquidity Pool Inspection**: Inspect pool reserves, shares, fee configuration, derived ratios, and optional recent activity.
- **📈 Market Trade History**: Retrieve recent trades for any Stellar asset pair, display per-trade details, and compute summary statistics (volume, average/high/low price).
- **📊 Account Offers & Claimable Balances**: Inspect open account offers, grouped trading pairs, and claimable balance predicates.
- **📜 Operations History**: Fetch Horizon operations, filter by account/type/limit, and normalize common operation details.
- **📤 Account Activity Export**: Export paginated transaction and operation history to JSON or CSV with date, asset, status, operation-type, and counterparty filters.
- **⏱️ Transaction Inclusion Delay**: Compare user-supplied submission times with Horizon inclusion and ledger close timestamps without treating `created_at` as submission time.
- **🧭 Interactive Mode**: Launch a guided menu when the CLI is run without arguments.
- **⏱️ Rate Limit Tracker**: Read and analyze HTTP headers (`X-Ratelimit-Limit`, `X-Ratelimit-Remaining`, `X-Ratelimit-Reset`) to help avoid rate limits in production.
- **📋 Health Dashboard**: Benchmark latency, check synchronization, and compare performance across multiple endpoints concurrently.
- **� Network Passphrase Inspection**: Validate known Stellar networks, inspect custom passphrases, and identify whether a passphrase matches Mainnet, Testnet, or Futurenet.
- **�💾 Multiple Output Formats**: Supports clean, human-readable CLI tables, raw JSON for automated scripting, or markdown exports.

## Installation

Ensure you have [Node.js](https://nodejs.org/) (>= 18.0.0) installed.

Clone the repository and install dependencies:

```bash
git clone https://github.com/your-org/stellar-api-inspector.git
cd stellar-api-inspector
npm install
```

Build the project:

```bash
npm run build
```

## Usage

Use the CLI driver via `npm run dev` or run the compiled output using `node dist/cli/index.js`.

### Interactive Mode

Run the CLI without arguments to launch a guided prompt workflow:

```bash
npm run dev
```

The interactive menu can collect inputs for Horizon inspection, Soroban inspection, account audit, health dashboard, transaction XDR decoding, operations history, and contract inspection. Before execution it prints a command summary and asks for confirmation.

### Network Passphrase Inspection
Inspect Stellar network passphrases and determine whether a supplied value matches a built-in network or represents a custom configuration:

```bash
npm run dev -- network
npm run dev -- network --passphrase testnet
npm run dev -- network --passphrase "Custom Network ; Local" --json
```

The command lists the built-in networks (Public Network, Testnet, and Futurenet) and reports whether the supplied value is known or custom. Empty input is rejected with a clear error.

### Horizon Endpoint Check
Verify that a Horizon endpoint is reachable, measure response latency, and display network metadata (passphrase, protocol version, Horizon/Core versions):

```bash
npm run dev -- horizon https://horizon-testnet.stellar.org
```

Example output includes response latency in milliseconds, network passphrase, protocol version, and software versions. Invalid URLs are rejected before connecting. Offline endpoints exit with code `1`.

#### Rate Limit Headers

When a Horizon server exposes rate limit headers (`X-Ratelimit-Limit`, `X-Ratelimit-Remaining`, `X-Ratelimit-Reset`), they are automatically parsed and displayed in the inspection table:

| Field | Description |
|---|---|
| Rate Limit (Max) | Total requests allowed per window |
| Rate Limit (Remaining) | Remaining requests, shown as `count (percent%)` |
| Rate Limit (Resets In) | Time until the window resets, formatted as `45s` or `1m 30s` |

The remaining quota is color-coded for quick scanning:
- **Green** — plenty of quota remaining (≥ 50%)
- **Yellow** — moderately used (10–49%)
- **Red ⚠ LOW** — below 10% — at risk of throttling

Horizon deployments that do not emit these headers show no rate limit rows — there are no errors or placeholder values.

```bash
# JSON output — rate limit fields included alongside all other metadata
npm run dev -- horizon https://horizon-testnet.stellar.org --json
```

**JSON output structure (rate limit fields):**
```json
{
  "ok": true,
  "data": {
    "info": {
      "url": "https://horizon-testnet.stellar.org",
      "status": "online",
      "latencyMs": 58,
      "rateLimit": {
        "limit": 3600,
        "remaining": 3540,
        "resetSeconds": 42,
        "usedPercent": 2,
        "remainingPercent": 98,
        "isLow": false,
        "hasRateLimitInfo": true
      }
    }
  }
}
```

When rate limit headers are absent, `rateLimit` fields are all `null`:
```json
"rateLimit": {
  "limit": null,
  "remaining": null,
  "resetSeconds": null,
  "usedPercent": null,
  "remainingPercent": null,
  "isLow": false,
  "hasRateLimitInfo": false
}
```

#### TLS / SSL Security Inspection

Every `horizon` inspection also evaluates the TLS/SSL security posture of the endpoint:

- **HTTPS enforcement** — endpoints served over plain `http://` are flagged with a warning and a recommendation to enable TLS.
- **Certificate metadata** — Common Name (CN), Subject Alternative Names (SANs), issuer, serial number, and signature algorithm.
- **Validity window** — `Valid From` / `Valid To` dates plus a live expiration countdown (`Expires In`).
- **Expiration warnings** — expired certificates and certificates expiring within 30 days are flagged.
- **Self-signed detection** — self-signed certificates are flagged with a recommendation to use a CA-issued certificate.
- **Protocol & cipher suite** — the negotiated TLS version and cipher suite are displayed; TLS 1.0 / TLS 1.1 are flagged as insecure.
- **Recommendations** — actionable remediation steps are printed for every warning.

The inspection connects with Node's `tls.connect` (`rejectUnauthorized: false`, inspection-only — no sensitive data is exchanged) and degrades gracefully: connection failures, timeouts, and missing certificates are reported without failing the command.

```bash
npm run dev -- horizon https://horizon-testnet.stellar.org
```

Example output section:

```text
--- TLS / SSL Security Inspection ---
┌──────────────────────────┬──────────────────────────────────────┐
│ Property                 │ Value                                │
├──────────────────────────┼──────────────────────────────────────┤
│ HTTPS Enabled            │ YES                                  │
│ Negotiated TLS Version   │ TLSv1.3                              │
│ Cipher Suite             │ TLS_AES_256_GCM_SHA384               │
│ Certificate CN           │ horizon-testnet.stellar.org          │
│ Subject Alt Names        │ DNS:horizon-testnet.stellar.org      │
│ Issuer                   │ R3                                   │
│ Serial Number            │ 03:...                               │
│ Signature Algorithm      │ sha256WithRSAEncryption              │
│ Valid From               │ Jun 15 00:00:00 2025 GMT             │
│ Valid To                 │ Jun 15 23:59:59 2026 GMT             │
│ Expires In               │ 310 day(s)                           │
│ Self-Signed              │ NO                                   │
└──────────────────────────┴──────────────────────────────────────┘
```

TLS findings are included in JSON output under the `tls` key:

```bash
npm run dev -- horizon https://horizon-testnet.stellar.org --json
```

```json
{
  "ok": true,
  "data": {
    "info": { "url": "https://horizon-testnet.stellar.org", "status": "online" },
    "feeStats": { },
    "tls": {
      "inspected": true,
      "httpsEnabled": true,
      "error": null,
      "tlsVersion": "TLSv1.3",
      "cipherSuite": "TLS_AES_256_GCM_SHA384",
      "insecureProtocol": false,
      "certificate": {
        "subject": { "C": "US", "O": "Let's Encrypt", "CN": "horizon-testnet.stellar.org" },
        "commonName": "horizon-testnet.stellar.org",
        "subjectAltNames": ["DNS:horizon-testnet.stellar.org"],
        "issuer": { "C": "US", "O": "Let's Encrypt", "CN": "R3" },
        "issuerCommonName": "R3",
        "serialNumber": "03:...",
        "signatureAlgorithm": "sha256WithRSAEncryption",
        "validFrom": "Jun 15 00:00:00 2025 GMT",
        "validTo": "Jun 15 23:59:59 2026 GMT",
        "expiresAt": "2026-06-15T23:59:59.000Z",
        "daysRemaining": 310,
        "expired": false,
        "expiringSoon": false,
        "selfSigned": false
      },
      "warnings": [],
      "recommendations": []
    }
  }
}
```

Endpoints served over plain `http://` report `httpsEnabled: false` with a warning recommending HTTPS. If the TLS handshake cannot be completed (timeout, connection refused, missing certificate), the command still succeeds and surfaces the failure under `tls.error` with a corresponding warning — Horizon endpoint inspection is never blocked by TLS issues.

### Account Activity Export

Export all available account transactions and their operations as nested JSON or one-operation-per-row CSV:

```bash
npm run dev -- account-activity-export G... --format json --since 2026-01-01T00:00:00Z
npm run dev -- account-activity-export G... --format csv --operation payment --asset USDC:GISSUER --output activity.csv
```

`--since` and `--until` are inclusive ISO-8601 timestamps. Filters can be combined; supported transaction statuses are `success` and `failed`. Without `--max-transactions`, pagination continues until Horizon reports the end of the account history. A specified maximum, malformed records, or failed operation pages are reported in the JSON completeness summary; incomplete exports exit with status `1` rather than appearing complete. CSV output has a fixed header and repeats transaction context for each operation. A transaction with no matching operations is omitted when operation, asset, or counterparty filters are active.

### Transaction Inclusion Delay

Analyze one or more transaction hashes and optionally provide submission timestamps captured by a client:

```bash
npm run dev -- tx-inclusion-delay HASH1 HASH2 \
  --submission HASH1=2026-01-01T12:00:00Z \
  --confirmed-submission HASH2=2026-01-01T12:00:05Z \
  --threshold-ms 30000 --json
```

Horizon transaction `created_at` and ledger `closed_at` are treated as inclusion/ledger timestamps, never as submission times. Submission-to-inclusion latency is calculated only for supplied ISO-8601 timestamps with an explicit timezone; user estimates and timestamps asserted as confirmed are aggregated separately. Missing or inconsistent timestamps and Horizon errors are listed as limitations, and the report marks its sample incomplete when measurements are unavailable.

### Sponsorship Audit
Inspect sponsorship counters and sponsorship metadata visible from an account payload:

```bash
npm run dev -- sponsorship G...
npm run dev -- sponsorship G... --json
```

The report distinguishes reserves sponsored by the account from reserves sponsored for the account and summarizes sponsored trustlines and signers where Horizon exposes that metadata.

### Liquidity Pool Inspection
Inspect a liquidity pool's current state:

```bash
npm run dev -- liquidity-pool <64-character-pool-id>
npm run dev -- liquidity-pool <64-character-pool-id> --activity --limit 25 --json
```

The report shows pool type, fee basis points, total shares, reserves, reserve shares, reserve ratio, and an approximate spot price. With `--activity`, recent pool trades, operations, and transactions are counted separately.

### Soroban RPC Inspection
Verify a Soroban RPC node's health, network configuration, protocol version, and ledger synchronization status:

```bash
npm run dev -- soroban https://soroban-testnet.stellar.org
```

The command runs three JSON-RPC calls concurrently to the endpoint:

| Call | What it returns |
|---|---|
| `getHealth` | Health status (`healthy` / degraded string) |
| `getNetwork` | Network passphrase and protocol version |
| `getLatestLedger` | Latest ledger sequence and close timestamp |

`getNetwork` and `getLatestLedger` are treated as **optional** — if the node doesn't support them the inspection still succeeds and those fields are shown as `Unknown`.

Unreachable endpoints or HTTP errors exit with code `3` and display a clear error message.

```bash
# JSON output — all fields serialized, ideal for monitoring pipelines
npm run dev -- soroban https://soroban-testnet.stellar.org --json

# Save to file
npm run dev -- soroban https://soroban-testnet.stellar.org --json --output soroban-report.json

# Verbose mode (shows debug-level RPC call traces)
npm run dev -- soroban https://soroban-testnet.stellar.org --verbose
```

**JSON output structure:**
```json
{
  "ok": true,
  "data": {
    "url": "https://soroban-testnet.stellar.org",
    "status": "online",
    "latencyMs": 112,
    "health": "healthy",
    "networkPassphrase": "Test SDF Network ; September 2015",
    "protocolVersion": 21,
    "latestLedgerSequence": 4500000,
    "latestLedgerCloseTime": 1700000000,
    "latestLedgerCloseTimeIso": "2023-11-14T22:13:20.000Z"
  }
}
```

### Soroban RPC Version Information

Retrieve a node's implementation and software build metadata through the read-only `getVersionInfo` RPC method:

```bash
npm run dev -- soroban-version https://soroban-testnet.stellar.org
```

The report normalizes implementation, server version, build, commit/revision, protocol version, and supported RPC version information when provided. Missing fields are shown as unavailable; the command does not infer metadata from the endpoint URL. It also includes the endpoint URL, request latency, and retrieval timestamp. The original JSON-RPC response is retained in JSON output as `rawResponse`.

Compare two nodes with `--compare`:

```bash
npm run dev -- soroban-version https://rpc-a.example.com --compare https://rpc-b.example.com
npm run dev -- soroban-version https://rpc-a.example.com --compare https://rpc-b.example.com --json
```

The comparison lists differences in implementation, server/build versions, revision, protocol version, and supported RPC versions. It reports whether the available software metadata matches; protocol or build differences are descriptive only and are not compatibility guarantees.

Responses are classified as `available`, `partially-available`, `unsupported` (the method is not implemented), `unreachable`, or `malformed`. Unsupported and partial responses still produce a diagnostic report; unreachable and malformed responses return a non-zero exit code. The command sends only `getVersionInfo` requests and performs no state-changing operations.

### Soroban RPC Capabilities Inspection

Inspect a Soroban RPC endpoint to discover supported methods, server information, and full capability details:

```bash
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org
```

The command inspects the RPC endpoint and displays:

- **Health Status** — Overall endpoint health (`healthy`, `degraded`, etc.)
- **Network Information** — Network passphrase and protocol version
- **Ledger Information** — Latest ledger sequence and close timestamp
- **Server Information** — Server name and version (when available)
- **Supported Methods** — Complete list of RPC methods the endpoint implements
- **Unsupported Methods** — Methods that are not available on this endpoint
- **Capability Summary** — Quick overview of total methods probed and support statistics

```bash
# Human-readable output
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org

# JSON output — ideal for automation and compatibility checking
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org --json

# Save to file
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org --output rpc-report.json

# Verbose mode (shows debug traces)
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org --verbose
```

**Example human-readable output:**

```text
=== Soroban RPC Capabilities Inspection ===

Property                 Value
─────────────────────────────────────────────────────────
Status                   ONLINE
Response Latency         145ms
Health Status            HEALTHY
Network Passphrase       Test SDF Network ; September 2015
Protocol Version         21
Latest Ledger Sequence   4500000

--- Server Information ---
Property                 Value
─────────────────────────────────────────────────────────
Name                     SorobanRPC
Version                  21.0.0

--- Ledger Information ---
Property                 Value
─────────────────────────────────────────────────────────
Latest Ledger Close Time 2023-11-14T22:13:20.000Z

--- Supported Methods (11) ---
Method
──────────────────────
getAccount
getContractData
getEvents
getHealth
getLatestLedger
getLedgerEntries
getNetwork
getSendTransaction
getServerInfo
getTransaction
simulateTransaction

--- Capability Summary ---
Metric                   Value
─────────────────────────────────────────────────────────
Total Methods Probed     12
Supported Methods        11
Unsupported Methods      1
```

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "url": "https://soroban-testnet.stellar.org",
    "status": "online",
    "latencyMs": 145,
    "health": "healthy",
    "networkPassphrase": "Test SDF Network ; September 2015",
    "protocolVersion": 21,
    "latestLedgerSequence": 4500000,
    "latestLedgerCloseTimeIso": "2023-11-14T22:13:20.000Z",
    "serverInfo": {
      "name": "SorobanRPC",
      "version": "21.0.0"
    },
    "supportedMethods": [
      "getAccount",
      "getContractData",
      "getEvents",
      "getHealth",
      "getLatestLedger",
      "getLedgerEntries",
      "getNetwork",
      "sendTransaction",
      "simulateTransaction",
      "getTransaction"
    ],
    "unsupportedMethods": [
      "getServerInfo"
    ]
  }
}
```

**Use cases:**

- **Pre-deployment validation** — Verify an RPC endpoint supports all methods your application needs before deploying.
- **Endpoint compatibility checking** — Quickly compare capabilities across multiple RPC providers.
- **Monitoring and alerting** — Track when endpoints lose support for critical methods.
- **CI/CD integration** — Automate RPC readiness checks using JSON output and `jq` queries.

Example jq query to extract supported methods:

```bash
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org --json | jq '.data.supportedMethods[]'
```

Example to check if specific methods are supported:

```bash
npm run dev -- rpc-capabilities https://soroban-testnet.stellar.org --json | jq '.data | {health, supportedMethodCount: (.supportedMethods | length)}'
```

### Account Audit
Audit a Stellar account's balances, subentries, thresholds, and signing weights:
```bash
npm run dev -- account G...
```
*(Optionally provide a custom Horizon URL with `-h` / `--horizon`)*

Account audits include a trustline health section for non-native assets:

- issuer flags: `auth_required`, `auth_revocable`, `auth_immutable`, and clawback status
- authorization state and liabilities-only/revoked trustlines
- balance utilization as a percentage of trustline limit
- warnings when utilization is at or above 99%

```bash
npm run dev -- account G... --horizon https://horizon-testnet.stellar.org --json
```

### Account Offers and Claimable Balances

Inspect open offers for an account and claimable balance predicate details:

```bash
npm run dev -- account-offers G... --limit 25
npm run dev -- claimable-balance <64-char-balance-id> --json
```

`account-offers` groups active offers by selling/buying pair and keeps the raw Horizon offer records in JSON output. `claimable-balance` reports the asset, amount, sponsor, last modified ledger, and claimant predicate descriptions.

### Account Merge Safety Audit
Run a read-only preflight on the source and destination accounts before preparing a merge:

```bash
npm run dev -- account-merge-audit G_SOURCE G_DESTINATION
npm run dev -- account-merge-audit G_SOURCE G_DESTINATION --history-depth 50 --json
```

The report retrieves both accounts and checks source XLM balance and liabilities, trustlines, offers, signers, data entries, subentry counts, and sponsorship counters. It classifies the result as `ready`, `requires-cleanup`, `destination-unavailable`, or `insufficient-information`; every non-ready result includes findings and suggested actions. JSON includes normalized counts and findings plus the raw Horizon account payload and raw offer records used by the checks.

This is a snapshot-based preflight, not a guarantee that a merge will execute: account state can change after inspection, Horizon history may be incomplete, and sponsorship counters do not enumerate every current ledger relationship. `--history-depth` optionally includes up to 200 recent source operations as supporting evidence, but historical operations do not establish current state. The command only performs GET requests; it never builds, signs, or submits a transaction.

### Soroban Contract Inspection

Inspect contract ledger entries exposed by Soroban RPC:

```bash
npm run dev -- contract C... --rpc https://soroban-testnet.stellar.org
```

The command concurrently queries the Soroban RPC endpoint for two things: the target contract's ledger entries (instance + WASM code) and the RPC node's network configuration (passphrase + protocol version). It extracts the WASM code hash, queries the referenced contract code entry, calculates remaining ledger lifetime when expiration metadata is available, and reports the storage footprint it inspected.

Configure TTL warning sensitivity:

```bash
npm run dev -- contract C... \
  --rpc https://soroban-testnet.stellar.org \
  --ttl-warning-ledgers 5000
```

Example output:

```text
=== Soroban Contract Inspection ===

Contract ID:        C...
RPC URL:           https://soroban-testnet.stellar.org
Network Passphrase: Test SDF Network ; September 2015
Protocol Version:   21
WASM Code Hash:     0202020202020202020202020202020202020202020202020202020202020202
Contract Owner:     C...
Current Ledger:     100
Instance Found:     YES
Code Entry Found:   YES
WASM Size:          4 Bytes

--- TTL & Expiration ---
Current TTL / Live Until Ledger: 105
Last Modified Ledger:            10
Remaining Ledger Lifetime:       5
Warning Threshold:               10 ledgers

--- Storage Footprint ---
Queried Ledger Entries:     2
Found Ledger Entries:       2
Instance Storage Entries:   1

⚠ Contract TTL is below warning threshold (5 ledgers remaining; threshold 10).
```

JSON output is available:

```bash
npm run dev -- contract C... --rpc https://soroban-testnet.stellar.org --json
```

**JSON output structure:**
```json
{
  "ok": true,
  "data": {
    "contractId": "C...",
    "rpcUrl": "https://soroban-testnet.stellar.org",
    "currentLedger": 100,
    "wasmHash": "0202...",
    "owner": "C...",
    "instance": {
      "found": true,
      "lastModifiedLedger": 10,
      "liveUntilLedger": 105,
      "currentTtl": 105,
      "remainingLedgers": 5
    },
    "code": {
      "found": true,
      "wasmSizeBytes": 4
    },
    "storage": {
      "footprint": ["...", "..."],
      "queriedEntryCount": 2,
      "foundEntryCount": 2,
      "instanceStorageEntryCount": 1
    },
    "warnings": ["Contract TTL is below warning threshold (5 ledgers remaining; threshold 10)."]
  }
}
```

If the RPC node cannot be reached, malformed contract IDs are rejected up-front with a clear error, and unknown contracts return a graceful `instance.found = false` result with an explanatory warning rather than an exception.

### Soroban Storage Cost Projection

Estimate future storage rent for persistent and temporary contract entries from observed sizes and TTLs, live network fee settings, and explicit growth and extension assumptions. Read-only; results are estimates, not network charges.

```bash
stellar-api-inspector storage-cost-projection <contractId> --rpc https://soroban-testnet.stellar.org --days 180 --growth-percent 5
stellar-api-inspector storage-cost-projection --input projection.json --format csv --output projection.csv
```

See [docs/storage-cost-projection.md](./docs/storage-cost-projection.md) for the input schema, cost model, and limitations.

### Soroban Contract Environment Metadata

Inspect the `contractenvmetav0` custom section in a local WASM artifact without network access:

```bash
npm run dev -- contract-env-meta --wasm ./contract.wasm
```

Deployed WASM can be selected by its 32-byte hex hash or by contract ID. A contract ID is resolved through its contract-instance ledger entry, then the referenced contract-code entry is read:

```bash
npm run dev -- contract-env-meta --wasm-hash 0123...abcd --rpc https://soroban-testnet.stellar.org
npm run dev -- contract-env-meta --contract-id C... --rpc https://soroban-testnet.stellar.org
```

Compare two artifacts by selecting one primary source and one `--compare-*` source. Supported pairs include local/local, local/deployed, and deployed/deployed:

```bash
npm run dev -- contract-env-meta --wasm ./old.wasm --compare-wasm ./new.wasm
npm run dev -- contract-env-meta --wasm ./local.wasm --compare-contract-id C... --rpc https://soroban-testnet.stellar.org
npm run dev -- contract-env-meta --contract-id C... --compare-contract-id C... --rpc https://soroban-testnet.stellar.org
```

The normalized report includes the environment interface version, observed protocol value, metadata entries, artifact hash, and a deterministic SHA-256 metadata fingerprint. JSON output also preserves the complete custom-section XDR as base64 and hex. Metadata states distinguish decoded, partially unsupported, absent, malformed, and unavailable artifacts. Unsupported XDR remains available in the raw representation.

Comparisons list added, removed, and changed normalized entries and indicate whether fingerprints match. Version differences are observations only: the command reports compatibility as **not assessed** unless an explicit compatibility rule is added. Deployed inspection uses read-only `getLedgerEntries` RPC calls; local inspection makes no network requests. Missing ledger entries and RPC failures are reported as unavailable artifacts.

```bash
npm run dev -- contract-env-meta --wasm ./contract.wasm --json
```

JSON results are returned in the standard `{ "ok": true, "data": ... }` envelope. Each artifact includes `normalized`, `rawMetadata`, `fingerprint`, `status`, and any diagnostic; comparisons are included under `comparison`.

### Operations History

Fetch and normalize recent Horizon operations:

```bash
npm run dev -- operations --limit 10 --type payment
```

Filter by account:

```bash
npm run dev -- operations \
  --horizon https://horizon-testnet.stellar.org \
  --account G... \
  --type change_trust \
  --limit 25
```

Supported normalized operation families include payments, create account, account merge, change trust, manage buy/sell offer, and path payment operations. Use `--json` for machine-readable output:

```bash
npm run dev -- operations --account G... --limit 10 --json
```

### Route, Effects, and Account Data Inspection

Inspect path payment routes, account data entries, transaction effects, and operation effects from Horizon:

```bash
npm run dev -- path-routes --mode strict-send --source-asset XLM --source-amount 10 --destination-account G...
npm run dev -- account-data G... --prefix app:
npm run dev -- tx-effects <64-char-transaction-hash> --limit 25
npm run dev -- operation-effects <operation-id> --json
```

`path-routes` supports both `strict-send` and `strict-receive` route discovery. Issued assets use `CODE:G...` notation, while native assets can be passed as `XLM` or `native`. The effects commands include normalized counts by effect type, account, and asset while preserving raw Horizon records in JSON output.

### Order Book Inspection
Query DEX order book depth, spread, and volume for a trading pair:

```bash
npm run dev -- orderbook XLM USDC:GBBD47IF6LWK7P7MDEVSCWR7D6WV3FYVHQRFFTL6PQGP54YPM7K32T6H
```

Native XLM can be specified as `XLM`, `native`, or `XLM:native`. JSON output is available with `--json`.

### Market Trade History

Retrieve and summarize recent trades for a Stellar asset pair from Horizon:

```bash
npm run dev -- trades XLM USDC:GBBD47IF6LWK7P7MDEVSCWR7D6WV3FYVHQRFFTL6PQGP54YPM7K32T6H
```

Native XLM can be specified as `XLM`, `native`, or `XLM:native`. Non-native assets use `CODE:ISSUER` format.

Control how many trades are returned with `--limit` (default: 20, max: 200):

```bash
npm run dev -- trades XLM USDC:GBBD47IF6LWK7P7MDEVSCWR7D6WV3FYVHQRFFTL6PQGP54YPM7K32T6H \
  --limit 50
```

Point at a different Horizon endpoint with `--horizon`:

```bash
npm run dev -- trades XLM USDC:GBBD47IF6LWK7P7MDEVSCWR7D6WV3FYVHQRFFTL6PQGP54YPM7K32T6H \
  --horizon https://horizon.stellar.org \
  --limit 100
```

The output shows a trade table followed by summary statistics:

```text
=== Market Trade History ===

Pair:    XLM / USDC:GBBD47IF...
Horizon: https://horizon-testnet.stellar.org
Latency: 62ms

┌──────────────────────┬──────────────────────┬───────────┬──────────────┬─────────────┬─────────────────┬───────────────────┐
│ Trade ID             │ Timestamp            │ Base      │ Counter      │ Price       │ Base Amount     │ Counter Amount    │
├──────────────────────┼──────────────────────┼───────────┼──────────────┼─────────────┼─────────────────┼───────────────────┤
│ 2163...              │ 2026-07-28T10:01:00Z │ XLM       │ USDC:GBBD... │ 0.1100000   │ 500.0000000     │ 55.0000000        │
│ 2162...              │ 2026-07-28T09:58:00Z │ XLM       │ USDC:GBBD... │ 0.1095000   │ 1200.0000000    │ 131.4000000       │
└──────────────────────┴──────────────────────┴───────────┴──────────────┴─────────────┴─────────────────┴───────────────────┘

--- Summary Statistics ---
┌──────────────────────┬─────────────────┐
│ Metric               │ Value           │
├──────────────────────┼─────────────────┤
│ Number of Trades     │ 2               │
│ Total Base Volume    │ 1700.0000000    │
│ Total Counter Volume │ 186.4000000     │
│ Average Price        │ 0.1097500       │
│ Highest Price        │ 0.1100000       │
│ Lowest Price         │ 0.1095000       │
└──────────────────────┴─────────────────┘
```

When no trades exist for the pair, the command exits cleanly with a `No recent trades found` message — no error or non-zero exit.

**JSON output** — ideal for analytics pipelines and dashboards:

```bash
npm run dev -- trades XLM USDC:GBBD47IF6LWK7P7MDEVSCWR7D6WV3FYVHQRFFTL6PQGP54YPM7K32T6H --json
```

```json
{
  "ok": true,
  "data": {
    "horizonUrl": "https://horizon-testnet.stellar.org",
    "baseLabel": "XLM",
    "counterLabel": "USDC:GBBD47IF...",
    "limit": 20,
    "latencyMs": 62,
    "trades": [
      {
        "id": "216334...",
        "ledgerCloseTime": "2026-07-28T10:01:00Z",
        "baseAsset": "XLM",
        "counterAsset": "USDC:GBBD47IF...",
        "baseAmount": "500.0000000",
        "counterAmount": "55.0000000",
        "price": 0.11
      }
    ],
    "stats": {
      "tradeCount": 1,
      "totalBaseVolume": 500,
      "totalCounterVolume": 55,
      "averagePrice": 0.11,
      "highestPrice": 0.11,
      "lowestPrice": 0.11
    }
  }
}
```

When the market has no recent trades the `trades` array is empty and all `stats` numeric fields are `null`:

```json
"stats": {
  "tradeCount": 0,
  "totalBaseVolume": 0,
  "totalCounterVolume": 0,
  "averagePrice": null,
  "highestPrice": null,
  "lowestPrice": null
}
```

Save output to a file:

```bash
npm run dev -- trades XLM USDC:GBBD47IF6LWK7P7MDEVSCWR7D6WV3FYVHQRFFTL6PQGP54YPM7K32T6H \
  --json --output trades-report.json
```
### Decode Transaction XDR
Decode a base64 TransactionEnvelope offline without network access:

```bash
npm run dev -- decode <xdrBase64>
npm run dev -- decode <xdrBase64> --network testnet --json
```

Supports multi-operation transactions, memo fields, time bounds, and signature inspection.

### Fee-Bump Transaction Analysis
Analyze a regular transaction or fee-bump `TransactionEnvelope` entirely offline. A fee-bump transaction wraps an inner transaction while a separate fee source pays the outer fee. This command displays both fee ceilings, computes the effective maximum fee rate as the outer fee divided by the inner operation count plus the fee-bump operation, and keeps outer and inner signatures distinct. Signer identities are reported only when decorated signature hints match known source/signer accounts. Transaction hashes are shown when an explicit network passphrase is supplied.

```bash
npm run dev -- fee-bump <xdrBase64>
npm run dev -- fee-bump <xdrBase64> --network testnet
npm run dev -- fee-bump <xdrBase64> --network 'Public Global Stellar Network ; September 2015' --json
```

The report preserves the exact supplied XDR in JSON output and includes normalized outer and inner transaction structures, transaction preconditions, concise operation summaries, fee relationships, and signature counts. It never requests private keys, signs or modifies a transaction, or submits it to a network.

### Envelope Signature Inventory
Inventory the decorated signatures carried by a `TransactionEnvelope` entirely offline (ISSUE-340). For each collection the command reports the signature count, each signature's index, and its encoded length (raw signature bytes and base64 length). Fee-bump envelopes report the outer fee-bump signatures separately from the inner transaction signatures. Empty collections are reported explicitly, and unusually large collections (more than 10 signatures) are flagged for review without being treated as invalid.

```bash
npm run dev -- envelope-signatures <xdrBase64>
npm run dev -- envelope-signatures <xdrBase64> --json
```

Diagnostic boundaries: this is a structural inventory only. It does not cryptographically verify signature bytes, match signature hints to accounts, evaluate signer weights or thresholds, or inspect authorization preimages. A non-zero signature count does not establish that a transaction is authorized or ready for submission. Malformed, truncated, or non-base64 input fails with an error (a JSON error envelope under `--json`).

### Signature Hint Inspection
Extract the decorated signature hints carried by a `TransactionEnvelope` entirely offline (ISSUE-338). For each signature the command reports its index, the exact 4 hint bytes as hex, and its raw signature length. Fee-bump envelopes list outer fee-bump signatures and inner transaction signatures in separate collections. Duplicate hints within a collection are reported.

Pass one or more `-s, --signer <G...>` public keys to compare hints. A signer's expected hint is derived with the Stellar SDK (the last four bytes of its Ed25519 public key). Each signature is classified as `matched` (exactly one supplied signer shares its hint), `ambiguous` (several supplied signers share it), or `unmatched`. Supplied signers that share a hint with each other are listed explicitly.

```bash
npm run dev -- signature-hints <xdrBase64>
npm run dev -- signature-hints <xdrBase64> --signer <G...> --signer <G...>
npm run dev -- signature-hints <xdrBase64> --signer <G...> --json
```

Security boundaries: a signature hint is a short, non-unique identifier. It is not cryptographic signature verification. Signature bytes are never verified against any key, and a `matched` status does not prove that a signature is valid or that the signer authorized the transaction. Ambiguous matches are reported without resolving them to a single signer. Signer weights and thresholds are not evaluated, and authorization preimages are not inspected. Invalid signer keys (including secret seeds, which are never echoed) and malformed, truncated, or non-base64 XDR fail with an actionable error (a JSON error envelope under `--json`).

### Account Public Key Fingerprints
Validate one or more Stellar account identifiers and generate a deterministic identity fingerprint for each (ISSUE-337). Identifiers are decoded with the Stellar SDK's `StrKey` utilities. The fingerprint is the SHA-256 digest (`sha256`, lowercase hex) of the raw 32-byte Ed25519 public key. The command works fully offline and never contacts a network.

```bash
npm run dev -- public-key-fingerprint <G...>
npm run dev -- public-key-fingerprint <G...> <G...> --json
```

Batch input is reported per entry, so valid and invalid identifiers can be mixed. Identifiers that decode to identical key bytes are listed as duplicate groups, and each group states whether it is an `identical_encoding` (exact encoded-string match) or an `equivalent_encoding` (the strings differ, for example by lowercase letters or surrounding whitespace, but decode to the same key). Input is trimmed and lowercase is normalized to canonical uppercase before validation. Checksums are still enforced. Each JSON entry includes the original identifier, the normalized `G...` form, the raw public key as hex, and the fingerprint. The JSON envelope includes `fingerprintAlgorithm`. The command exits with code 1 when any entry is invalid, and reports every entry either way.

Compatibility and boundaries: only `G...` Ed25519 account IDs are accepted. Muxed (`M...`) addresses are rejected rather than reduced to their underlying key, because the muxed ID makes them a distinct identifier. Contract (`C...`) and other non-account StrKey versions are rejected with a version diagnostic. Secret seeds (`S...`) are rejected before any decoding; they are shown only as `S[REDACTED]` and are never printed to stdout, logs, or JSON. A fingerprint identifies a key, not an account's existence, balance, signers, or authorization. Fingerprints are not stable across a change of hash algorithm, so compare only fingerprints produced with the same `fingerprintAlgorithm`.

### Legacy Inflation Destination Inspection
Inspect the account-level `inflation_destination` field (ISSUE-339) from Horizon or from a historical account response fixture. The field is read from `inflation_destination`, `inflation_dest`, `inflationDestination`, or `inflationDest`, and accepts a single account object, a Horizon `_embedded.records` page containing one record, or a one-element array. The destination is validated as a Stellar Ed25519 account ID using the SDK's `StrKey` utilities; malformed values receive length, prefix, or checksum diagnostics, and secret seeds are redacted in output.

```bash
npm run dev -- inflation-destination <accountId>
npm run dev -- inflation-destination --file ./fixtures/historical-account.json --json
```

Every result is labelled as a legacy, inactive mechanism. Inflation was deactivated in protocol version 12, so a configured destination does not enable inflation rewards. A missing field is reported as `absent` and is not an error, since modern Horizon responses usually omit it. Validation checks format and checksum only; it does not confirm that the destination account exists.

### Ledger Header Inspection
Retrieve and summarize information about a specific Stellar ledger using Horizon (`GET /ledgers/{sequence}`):

```bash
npm run dev -- ledger 57000000
```

The command prints a human-readable table containing the ledger's metadata and consensus activity:

- **Sequence & identifiers** — sequence number, ledger hash, previous ledger hash
- **Activity** — transaction count, successful transaction count, operation count, close timestamp
- **Protocol** — Stellar protocol version in effect at close time
- **Network economics** — base fee, base reserve, network totals (`total_coins`, `fee_pool`, `max_tx_set_size`) when the Horizon version exposes them

```bash
# Target a custom Horizon endpoint
npm run dev -- ledger 57000000 --horizon https://horizon.stellar.org

# Surface Horizon-provided links to related transactions/operations
npm run dev -- ledger 57000000 --show-links

# JSON output for monitoring pipelines or shell scripting
npm run dev -- ledger 57000000 --json
npm run dev -- ledger 57000000 --json --output ledger-57000000.json
```

**JSON output structure:**
```json
{
  "ok": true,
  "data": {
    "horizonUrl": "https://horizon-testnet.stellar.org",
    "ledger": {
      "id": "...",
      "sequence": 57000000,
      "hash": "...",
      "prev_hash": "...",
      "transaction_count": 12,
      "successful_transaction_count": 12,
      "operation_count": 38,
      "closed_at": "2024-01-15T12:00:00Z",
      "total_coins": "105000000.0000000",
      "fee_pool": "100.5",
      "base_fee": 100,
      "base_reserve": "5000000",
      "max_tx_set_size": 1000,
      "protocol_version": 21,
      "_links": { "self": { "href": "..." }, "transactions": { "href": "..." } }
    }
  }
}
```

When the ledger is unknown to the Horizon node (commonly a future or
not-yet-finalized sequence number), the CLI prints a clear error,
emits an `ok: false` JSON envelope with a non-zero code, and exits without
silently hanging. Input validation rejects non-numeric or non-positive
sequences before any network call is made.

### Transaction Submission Test
Measure Horizon transaction submission latency with a lightweight self-payment:

```bash
export STELLAR_SECRET_KEY=S...
npm run dev -- tx-test
```

Requires a funded testnet account. Optionally set `HORIZON_URL` to target a different endpoint. JSON output available with `--json`.

### Multi-Endpoint Health Dashboard
Concurrently inspect up to 10 Horizon endpoints and generate a comparison scorecard showing availability, latency, ledger sequence, and sync lag:

```bash
npm run dev -- health https://horizon.stellar.org https://horizon-testnet.stellar.org
```

Example with three endpoints:

```bash
npm run dev -- health \
  https://horizon.stellar.org \
  https://horizon-testnet.stellar.org \
  https://horizon-futurenet.stellar.org
```

The dashboard displays a summary banner followed by a per-endpoint scorecard:

- **Status** — ONLINE / OFFLINE
- **Latency** — round-trip time in milliseconds
- **Latest Ledger** — the most recent ledger sequence reported by each node
- **Lag** — how many ledgers behind the most-synced peer; endpoints lagging by more than 3 ledgers are highlighted in red with a ⚠ warning
- **Protocol** — protocol version

Endpoints are queried **concurrently**, so the total wall-clock time equals roughly the slowest single endpoint response.

```bash
# JSON output — ideal for CI pipelines, monitoring, and jq queries
npm run dev -- health https://horizon.stellar.org https://horizon-testnet.stellar.org --json

# Parse with jq
npm run dev -- health https://horizon.stellar.org --json | jq '.data.summary'
npm run dev -- health https://horizon.stellar.org --json | jq '.data.endpoints[] | {endpoint, status, ledgerLag}'

# Save to file
npm run dev -- health https://horizon.stellar.org https://horizon-testnet.stellar.org --json --output health-report.json
```

**JSON output structure:**
```json
{
  "ok": true,
  "data": {
    "checkedAt": "2024-01-15T12:00:00.000Z",
    "summary": {
      "total": 2,
      "online": 2,
      "offline": 0,
      "lagging": 0,
      "maxLedger": 50000000
    },
    "endpoints": [
      {
        "endpoint": "https://horizon.stellar.org",
        "status": "online",
        "latencyMs": 45,
        "latestLedger": 50000000,
        "ledgerLag": 0,
        "lagging": false,
        "protocolVersion": 21,
        "horizonVersion": "2.28.0"
      }
    ]
  }
}
```

### Ledger Range Analysis

Analyze a range of consecutive Stellar ledgers to understand network performance, transaction throughput, and protocol behavior:

```bash
npm run dev -- ledgers 57000000 57000100
```

The command retrieves ledger information across the specified range and displays aggregate metrics:

- **Total Ledgers Analyzed** — count of ledgers successfully retrieved
- **Total Transactions** — sum of all transactions in the range
- **Total Operations** — sum of all operations in the range
- **Avg Transactions / Ledger** — mean transactions per ledger
- **Avg Operations / Ledger** — mean operations per ledger
- **Avg Close Interval** — average time between consecutive ledger closes

Ledgers with unusually high transaction counts (exceeding the mean + 2σ threshold) are highlighted in a separate table.

Use a custom Horizon endpoint with `-h`:

```bash
npm run dev -- ledgers 57000000 57000100 -h https://horizon.stellar.org
```

Control the maximum range size with `--max-range` (default: 200):

```bash
npm run dev -- ledgers 57000000 57000500 --max-range 500
```

Invalid ranges (start > end, non-positive integers, ranges exceeding the max) return clear error messages:

```bash
$ npm run dev -- ledgers 100 50
# End sequence must be greater than or equal to start sequence

$ npm run dev -- ledgers -1 100
# Start sequence must be a positive integer
```

Missing or unavailable ledgers within the range are reported:

```bash
npm run dev -- ledgers 57000000 57000010 --json
```

**Example JSON output:**

### Protocol Upgrade Timeline

Report protocol-version changes recorded in ledger headers across a bounded range, from Horizon or from exported ledger header data:

```bash
npm run dev -- protocol-upgrade-timeline 57000000 57000100 -h https://horizon.stellar.org
npm run dev -- protocol-upgrade-timeline 100 400 --input exported-headers.json --json
```

Transitions are reported as `confirmed` only when the transition ledger can be established; gaps produce `unresolved` transitions without a fabricated ledger. See [docs/protocol-upgrade-timeline.md](docs/protocol-upgrade-timeline.md) for input formats, output and limitations.

### Signed-Payload Signer Inspection

Decode and validate Ed25519 signed-payload signers (`P...`), either directly or from an account response JSON:

```bash
npm run dev -- signed-payload-signer PAYLOAD_SIGNER_STRKEY
npm run dev -- signed-payload-signer account-response.json --json
```

The public key and payload are shown separately, with the original bytes kept as hex and base64. Weights and thresholds are not evaluated. See [docs/signed-payload-signer-inspection.md](docs/signed-payload-signer-inspection.md) for structure, finding codes and limitations.

### Ledger Reference and Extra Signer Inspection

```bash
npm run dev -- ledger-hash-chain ./ledgers.json --starting-hash <hex>
npm run dev -- ledger-previous-hash ./header.xdr --expected-hash <hex>
npm run dev -- tx-set-previous-ledger ./tx-set.xdr --expected-hash <hex>
npm run dev -- tx-extra-signers ./tx.xdr --account-file ./account.json
```

See [ledger-hash-chain](docs/ledger-hash-chain.md), [ledger-previous-hash](docs/ledger-previous-hash.md), [tx-set-previous-ledger](docs/tx-set-previous-ledger.md) and [tx-extra-signers](docs/tx-extra-signers.md) for input formats, results and limitations.
### Transaction SLA Monitoring

Evaluate inclusion time, failure ratio and unresolved age against your own objectives, per workflow:

```bash
npm run dev -- tx-sla-monitor --config sla.json --observations observations.json
npm run dev -- tx-sla-monitor --config sla.json --observations observations.json \
  --horizon https://horizon.stellar.org --format prometheus
```

Read-only. Missing data is reported as unavailable and never counted as a violation. See [docs/tx-sla-monitor.md](docs/tx-sla-monitor.md) for the configuration schema, exit codes, assumptions and limitations.

### Home Domain DNS Resolution

Inspect DNS resolution (A, AAAA, CNAME) of a Stellar home domain, either supplied directly or read from an account's `home_domain` via Horizon:

```bash
npm run dev -- home-domain-dns example.com
npm run dev -- home-domain-dns --account GABC...XYZ --horizon https://horizon.stellar.org
npm run dev -- home-domain-dns example.com --resolver 1.1.1.1 --timeout 3000 --json
```

Results are DNS observations only. Successful resolution does not prove domain ownership or that `stellar.toml` is available or valid. See [docs/home-domain-dns.md](docs/home-domain-dns.md) for resolver behavior, timeouts, JSON output and limitations.

### Soroban Transaction Inspection

Inspect execution details of a Soroban transaction after submission — including execution status, ledger, return value, resource consumption, fee breakdown, contract events, and diagnostic events:

```bash
npm run dev -- soroban-tx <transactionHash>
```

Specify a custom RPC endpoint with `--rpc`:

```bash
npm run dev -- soroban-tx <transactionHash> \
  --rpc https://soroban-testnet.stellar.org
```

The transaction hash must be a 64-character hexadecimal string. Invalid hashes are rejected before any network call is made.

**Status values:**

| Status | Meaning |
|--------|---------|
| `SUCCESS` | Contract invocation completed successfully |
| `FAILED` | Transaction was included in a ledger but the contract execution failed |
| `PENDING` | Transaction has been submitted but not yet included in a ledger |
| `NOT_FOUND` | Transaction hash is unknown to the node (expired or never submitted) |

**Handling failed executions:**

When a contract invocation fails, `soroban-tx` still displays all available information — ledger sequence, resource usage, and any diagnostic events emitted before the failure — making it straightforward to diagnose what went wrong:

```bash
npm run dev -- soroban-tx <failedTxHash> --rpc https://soroban-testnet.stellar.org
```

A `⚠ Contract invocation failed` warning is shown at the bottom of the output, and the exit code is non-zero.

**JSON output:**

```bash
npm run dev -- soroban-tx <transactionHash> --json
```

JSON output structure:
### Multi-Endpoint Compatibility Comparison

Compare configuration, compatibility, and health across multiple Stellar endpoints (both Horizon and Soroban RPC). The command automatically detects the endpoint type, gathers metadata, and highlights configuration differences.

```bash
npm run dev -- compare-endpoints https://horizon.stellar.org https://rpc.example.com
```

Compare endpoints from different Stellar networks:

```bash
npm run dev -- compare-endpoints \
  https://horizon.stellar.org \
  https://horizon-testnet.stellar.org \
  https://soroban-testnet.stellar.org
```

The comparison table shows the following for each endpoint:

| Column | Description |
|--------|-------------|
| Endpoint URL | The normalized URL of the endpoint |
| Type | Detected service type: `Horizon`, `Soroban RPC`, or `Unknown` |
| Status | `ONLINE` or `OFFLINE` |
| Latency | Round-trip response time in milliseconds |
| Network Passphrase | The Stellar network passphrase (e.g. "Public Global Stellar Network ; September 2015") |
| Protocol | Stellar protocol version number |
| Latest Ledger | The most recent ledger sequence reported by the endpoint |
| Health | Health status (HTTP status for Horizon, "healthy" for Soroban, or error message for offline) |

Differences between endpoints are highlighted:

- **Network mismatches** are shown in red — endpoints may be on different Stellar networks
- **Protocol version mismatches** are highlighted in yellow
- **Offline endpoints** are reported as warnings

#### Configurable timeout

Set a custom request timeout in milliseconds:

```bash
npm run dev -- compare-endpoints https://horizon.stellar.org https://horizon-testnet.stellar.org --timeout 15000
```

#### JSON output

```bash
npm run dev -- compare-endpoints https://horizon.stellar.org https://horizon-testnet.stellar.org --json
```

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "horizonUrl": "https://horizon-testnet.stellar.org",
    "range": {
      "start": 57000000,
      "end": 57000100,
      "requestedSize": 101,
      "maxRange": 200
    },
    "summary": {
      "totalLedgers": 101,
      "totalTransactions": 452,
      "totalOperations": 1080,
      "avgTransactionsPerLedger": 4.48,
      "avgOperationsPerLedger": 10.69,
      "avgLedgerCloseIntervalSeconds": 5.0,
      "missingLedgers": 0,
      "missingSequences": []
    },
    "highActivityLedgers": [
      {
        "sequence": 57000050,
        "transactionCount": 85,
        "operationCount": 200,
        "threshold": 32
      }
    ]
  }
}
```

    "hash": "aabbcc...",
    "rpcUrl": "https://soroban-testnet.stellar.org",
    "latencyMs": 84,
    "status": "SUCCESS",
    "ledger": 5000000,
    "ledgerCloseTime": 1700000000,
    "ledgerCloseTimeIso": "2023-11-14T22:13:20.000Z",
    "returnValue": "AAAAAQAAAA==",
    "events": [
      {
        "type": "contract",
        "contractId": "C...",
        "topics": ["AAAAA=", "BBBBB="],
        "data": "CCCCC="
      }
    ],
    "diagnosticEvents": [],
    "resources": {
      "instructions": 1000000,
      "readBytes": 512,
      "writeBytes": 256,
      "readLedgerEntries": 3,
      "writeLedgerEntries": 1
    },
    "fee": {
      "totalFee": 1500,
      "inclusionFee": 100,
      "resourceFeeCharged": 1400,
      "refundableFee": 200
    },
    "contractFailed": false
    "endpoints": [
      {
        "url": "https://horizon.stellar.org",
        "type": "horizon",
        "status": "online",
        "latencyMs": 120,
        "networkPassphrase": "Public Global Stellar Network ; September 2015",
        "protocolVersion": 21,
        "latestLedger": 50000000,
        "healthStatus": "HTTP 200"
      },
      {
        "url": "https://horizon-testnet.stellar.org",
        "type": "horizon",
        "status": "online",
        "latencyMs": 85,
        "networkPassphrase": "Test SDF Network ; September 2015",
        "protocolVersion": 21,
        "latestLedger": 45000000,
        "healthStatus": "HTTP 200"
      }
    ],
    "differences": {
      "networkMismatch": true,
      "protocolMismatch": false,
      "hasOfflineEndpoints": false
    },
    "checkedAt": "2024-01-15T12:00:00.000Z"
  }
}
```

Save to file:

```bash
npm run dev -- soroban-tx <transactionHash> --json --output tx-report.json
npm run dev -- compare-endpoints https://horizon.stellar.org https://horizon-testnet.stellar.org --json --output comparison.json
```

### Transaction Result Analysis

Inspect the protocol-level outcome of a transaction retrieved from Horizon:

```bash
npm run dev -- result <transactionHash>
npm run dev -- result <transactionHash> --horizon https://horizon.stellar.org
npm run dev -- result <transactionHash> --json
npm run dev -- result <transactionHash> --verbose
```

The report distinguishes successful transactions, transaction-level failures, and operation-level failures. It includes the ledger sequence, result code and explanation, whether operations were applied, fee charged, operation count, and any operation result codes. Failed transactions are atomic: when a transaction or operation fails, its operations are not applied, though the transaction fee may still be charged.

Common result codes include:

| Code | Meaning |
|---|---|
| `tx_bad_seq` | The transaction sequence number is invalid or out of date. |
| `tx_bad_auth` | The transaction is missing required signatures. |
| `tx_insufficient_balance` | The source account cannot cover the transaction fee. |
| `tx_insufficient_fee` | The transaction fee is below the network minimum. |
| `tx_too_early` / `tx_too_late` | The transaction fell outside its time bounds. |
| `tx_failed` | An operation failed; operation-specific results follow when available. |
| `PAYMENT_UNDERFUNDED` | A payment source does not have enough balance. |

Unknown result codes remain in the report with a generic description rather than causing analysis to fail. The extensible result registry is exported from `src/services/transaction-result-analyzer.ts`. JSON output retains the raw XDR as `resultXdr`; `--verbose` adds decoded result details:

```bash
npm run dev -- result <transactionHash> --json --verbose
```

### Transaction Operation Analysis

Analyze a Stellar transaction with human-readable operation descriptions, asset movement summaries, and structured JSON output:

```bash
npm run dev -- analyze-tx <transactionHash>
```

The command fetches transaction details and associated operations from Horizon, decodes each operation into a human-readable description, and generates a comprehensive report suitable for debugging and auditing.

**Supported operation types:**

- **Payment** — source, destination, amount, asset
- **Path Payment (Strict Receive)** — source, destination, amount, path, source asset
- **Path Payment (Strict Send)** — same as above with destination minimum
- **Create Account** — funder, new account, starting balance
- **Change Trust** — trustor, asset, limit, trustee
- **Manage Sell Offer** — selling asset, buying asset, amount, price, offer ID
- **Manage Buy Offer** — selling asset, buying asset, amount, price, offer ID
- **Create Passive Sell Offer** — selling asset, buying asset, amount, price
- **Account Merge** — source, destination
- **Set Options** — thresholds, signer updates, flags, home domain, master key weight
- **Allow Trust** — trustor, trustee, asset, authorization status
- **Inflation** — source account
- **Manage Data** — source account, data name/value
- **Bump Sequence** — source account, new sequence
- **Create/Claim Claimable Balance** — source, asset, amount, claimants
- **Sponsorship Operations** — begin/end sponsoring, revoke sponsorship
- **Clawback** — source, asset, amount
- **Liquidity Pool Operations** — deposit/withdraw, asset amounts, price range

Report includes a transaction summary (hash, source account, ledger, status, fee, memo) followed by a human-readable operation list and an asset movement summary.

```bash
# Analyze a specific transaction
npm run dev -- analyze-tx <64-char-hex-hash>

# Use a custom Horizon endpoint
npm run dev -- analyze-tx <hash> --horizon https://horizon.stellar.org

# JSON output for automated processing
npm run dev -- analyze-tx <hash> --json

# Save output to file
npm run dev -- analyze-tx <hash> --json --output analysis.json
```

**Example human-readable output:**

```text
=== Transaction Analysis Report ===

┌──────────────────────┬────────────────────────────────────────────────────┐
│ Property             │ Value                                              │
├──────────────────────┼────────────────────────────────────────────────────┤
│ Transaction Hash     │ ccf9e7f...                                         │
│ Source Account       │ G...                                               │
│ Ledger Sequence      │ 50000000                                           │
│ Status               │ SUCCESSFUL                                         │
│ Fee Charged          │ 100 stroops                                        │
│ Memo Type            │ text                                               │
│ Memo Value           │ Test memo                                          │
│ Operation Count      │ 3                                                  │
└──────────────────────┴────────────────────────────────────────────────────┘

--- Operations (3) ---

┌───┬───────────────────────┬──────────────────────────────────────────────────┐
│ # │ Type                  │ Description                                      │
├───┼───────────────────────┼──────────────────────────────────────────────────┤
│ 1 │ payment               │ G... sent 100.0000000 XLM to G...                │
│ 2 │ create_account        │ G... funded new account G... with 2.0000000 XLM  │
│ 3 │ set_options           │ G... updated account settings -- home domain: ...│
└───┴───────────────────────┴──────────────────────────────────────────────────┘

--- Asset Movement Summary ---

┌──────────────────┬───────────────────────────────────────────────────────────┐
│ Type             │ Details                                                   │
├──────────────────┼───────────────────────────────────────────────────────────┤
│ XLM Sent         │ G... sent 100.0000000 XLM to G...                         │
│ Account Funded   │ G... funded new account G... with 2.0000000 XLM            │
└──────────────────┴───────────────────────────────────────────────────────────┘
```

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "transaction": {
      "hash": "ccf9e7f...",
      "sourceAccount": "G...",
      "ledger": 50000000,
      "successful": true,
      "feeCharged": "100",
      "maxFee": "150",
      "memoType": "text",
      "memoValue": "Test memo",
      "operationCount": 3,
      "createdAt": "2026-01-15T12:00:00Z",
      "horizonUrl": "https://horizon-testnet.stellar.org"
    },
    "operations": [
      {
        "index": 0,
        "type": "payment",
        "description": "G... sent 100.0000000 XLM to G...",
        "details": {
          "source": "G...",
          "destination": "G...",
          "amount": "100.0000000",
          "asset": "XLM"
        },
        "supported": true
      }
    ],
    "assetSummary": {
      "movements": [
        {
          "type": "payment",
          "description": "G... sent 100.0000000 XLM to G..."
        }
      ]
    }
  }
}
```

### Stellar Core Prometheus Metrics Inspection

Inspect locally exported Prometheus metrics snapshots from Stellar Core without connecting to a running node:

```bash
npm run dev -- core-metrics ./fixtures/metrics-1.prom
npm run dev -- core-metrics ./fixtures/metrics-1.prom --json
npm run dev -- core-metrics ./fixtures/metrics-1.prom --output metrics-report.json
```

**Supported input formats:** Prometheus text exposition format (`# HELP`, `# TYPE`, and sample lines). Counters, gauges, histograms (`_bucket`, `_sum`, `_count`), and summaries (quantiles, `_sum`, `_count`) are parsed according to their declared type. Metric names, labels, and timestamps are preserved where present.

**Comparison and thresholds:**

```bash
# Compare two snapshots
npm run dev -- core-metrics ./fixtures/metrics-1.prom --compare ./fixtures/metrics-2.prom

# Flag metric values above a threshold (repeatable)
npm run dev -- core-metrics ./fixtures/metrics-1.prom \
  --threshold 'stellar_core_ledger_close_time_seconds>5' \
  --threshold 'stellar_core_peer_count<3'
```

- Counter changes are calculated only when both observations are comparable; counter resets are reported as resets, not as ordinary decreases.
- Missing, newly appearing, and changed series are listed separately.
- Missing metrics are **not** treated as failures — availability varies by Stellar Core version and deployment configuration.
- Threshold warnings are heuristic and clearly labeled as such, distinct from observed values and calculated changes.

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "source": "./fixtures/metrics-1.prom",
    "summary": {
      "metricCount": 12,
      "seriesCount": 34,
      "byType": { "counter": 5, "gauge": 4, "histogram": 2, "summary": 1 }
    },
    "metrics": [
      {
        "name": "stellar_core_ledger_close_time_seconds",
        "type": "gauge",
        "help": "Ledger close time in seconds",
        "series": [
          { "labels": { "ledger": "50000000" }, "value": 5.1, "timestamp": null }
        ]
      }
    ],
    "comparison": {
      "changed": [],
      "missing": [],
      "new": [],
      "counterResets": []
    },
    "warnings": [],
    "diagnostics": []
  }
}
```

**Limitations:** Timestamps are only available when present in the export. Counter changes require comparable observations; resets and gaps are reported explicitly. Malformed samples, duplicate series, and unsupported representations are reported as diagnostics rather than aborting the inspection.

### Stellar Core Metrics Export Validation

Validate the structural consistency of a local Prometheus metrics export:

```bash
npm run dev -- core-metrics-validate ./fixtures/metrics-1.prom
npm run dev -- core-metrics-validate ./fixtures/metrics-1.prom --json
npm run dev -- core-metrics-validate ./fixtures/metrics-1.prom --output validation.json
```

The validator reuses the metrics parser and checks:

- metric name and exposition syntax
- consistency between `# TYPE` declarations and sample types
- duplicate metric declarations and conflicting type definitions
- label formatting and duplicate label names
- duplicate time series within the same export
- histogram bucket ordering and cumulative bucket consistency
- summary quantile representations
- invalid numeric samples (including non-finite values where prohibited)

Findings carry a severity (`error`, `warning`, `info`) and a source location (line/column) where available. Missing optional metadata (such as `# HELP`) is reported as informational, not as a format violation. Validation is read-only and never modifies the supplied files.

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "source": "./fixtures/metrics-1.prom",
    "valid": false,
    "counts": { "error": 1, "warning": 2, "info": 1 },
    "findings": [
      {
        "severity": "error",
        "code": "duplicate-series",
        "message": "Duplicate time series for stellar_core_peer_count{type=\"inbound\"}",
        "location": { "line": 42, "column": 1 }
      }
    ]
  }
}
```

### Stellar Core SCP Consensus State Inspection

Inspect locally supplied Stellar Core SCP status or diagnostic output:

```bash
npm run dev -- scp-state ./fixtures/scp-status.json
npm run dev -- scp-state ./fixtures/scp-status.json --compare ./fixtures/scp-status-2.json
npm run dev -- scp-state ./fixtures/scp-status.json --json
```

**Supported input formats:** documented SCP status/diagnostic representations supplied as local files. The command extracts ledger slot identifiers, nomination and ballot phase information, and commit/prepared/externalized state where exposed by the input, and summarizes consensus state per ledger slot.

- Inconsistent or malformed slot references are reported with source references.
- Potentially stalled states are reported only when timestamps or repeated observations support the finding.
- Missing or unavailable consensus fields are reported as unavailable, not as confirmed failures.
- The report clearly distinguishes **local observations**, **inferred conditions**, and **conclusions that require additional network data**. A single local snapshot never establishes network-wide consensus health.

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "source": "./fixtures/scp-status.json",
    "slots": [
      {
        "slot": 50000000,
        "nomination": { "phase": "nominating", "values": [] },
        "ballot": { "counter": 2, "value": "..." },
        "state": "externalized",
        "observedAt": "2024-01-15T12:00:00.000Z"
      }
    ],
    "comparison": { "changes": [] },
    "observations": [],
    "inferences": [],
    "requiresNetworkData": [],
    "diagnostics": []
  }
}
```

### Stellar Core Administrative Endpoint Security Audit

Audit administrative endpoint exposure from local Stellar Core configuration:

```bash
npm run dev -- core-endpoint-audit ./fixtures/stellar-core.cfg
npm run dev -- core-endpoint-audit ./fixtures/stellar-core.cfg --listening ./fixtures/listening.json
npm run dev -- core-endpoint-audit ./fixtures/stellar-core.cfg --json
```

The audit reuses the existing Stellar Core configuration parsing utilities and identifies documented HTTP administrative and operational interfaces, their configured binding addresses and ports, and available access-control settings.

- Binding addresses are classified as loopback, private, wildcard, or public.
- Administrative interfaces bound to potentially public addresses are flagged with severity levels and remediation guidance.
- Unexpected or conflicting port assignments are reported where configuration information is sufficient.
- Missing or weak access-control settings are flagged only where the endpoint's documented security model supports them.
- Missing information is reported as **inconclusive**, not as a confirmed vulnerability.
- The report distinguishes **configured exposure** from **independently verified network reachability**. A publicly bound endpoint is not assumed to be reachable through the surrounding network.
- Optional `--listening` comparison uses an explicitly supplied listening-interface diagnostic; the audit performs no administrative requests and never modifies configuration.
- Sensitive configuration values (such as secrets and keys) are redacted from all output formats.

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "source": "./fixtures/stellar-core.cfg",
    "endpoints": [
      {
        "name": "HTTP_PORT",
        "address": "0.0.0.0",
        "port": 11626,
        "classification": "wildcard",
        "accessControl": "none",
        "severity": "high",
        "findings": ["Administrative interface bound to a wildcard address"],
        "remediation": ["Bind to 127.0.0.1 or restrict access with a firewall"]
      }
    ],
    "listeningComparison": null,
    "inconclusive": [],
    "notes": ["Configured exposure is not verified external reachability."]
  }
}
```

### Ledger Operation Type Distribution Report

Analyze the distribution of operation types across locally supplied Stellar Core ledger transaction artifacts (base64 XDR `TransactionEnvelope` files) without network access:

```bash
npm run dev -- ledger-op-distribution ./fixtures/ledger-50000000.xdr
npm run dev -- ledger-op-distribution ./fixtures/ledger-50000000.xdr --json
npm run dev -- ledger-op-distribution ./fixtures/ledger-50000000.xdr --output op-distribution.json
```

Multiple ledger artifacts can be supplied for comparison, and results can be filtered by operation type or ledger sequence:

```bash
# Compare operation distributions across several ledgers
npm run dev -- ledger-op-distribution ./fixtures/ledger-1.xdr ./fixtures/ledger-2.xdr

# Filter by operation type and/or ledger sequence
npm run dev -- ledger-op-distribution ./fixtures/ledger-1.xdr --type payment --type change_trust
npm run dev -- ledger-op-distribution ./fixtures/ledger-1.xdr ./fixtures/ledger-2.xdr --ledger 50000000

# Include transaction hash references for selected operation records
npm run dev -- ledger-op-distribution ./fixtures/ledger-1.xdr --include-tx-hashes --json
```

**Supported XDR envelope versions:** `ENVELOPE_TYPE_TX` (`tx`), `ENVELOPE_TYPE_TX_V0` (`txV0`), and `ENVELOPE_TYPE_TX_FEE_BUMP` (`txFeeBump`, whose inner transaction is decoded as a v1 `tx`). Operation types are classified using the existing Stellar XDR definitions; no operation type is inferred from heuristics.

**Counting rules:**

- **Operation count** — every operation occurrence is counted, including repeated operations of the same type within a single transaction. A transaction with three `payment` operations contributes `3` to the `payment` operation count.
- **Transaction count** — the number of *distinct* transactions containing at least one operation of that type. The same transaction with three `payment` operations contributes `1` to the `payment` transaction count. Operation counts and transaction counts are always reported separately and never conflated.
- **Percentage share** — each operation type's share is `operationCount / totalOperations * 100`, rounded to two decimal places. Shares are computed over the total number of decoded operations in the analyzed population (after filtering, when filters are applied), so shares always sum to approximately 100%.
- **Operation source accounts** — an operation's own source account (when present) is distinct from the transaction's source account and does not affect counting.

**Grouping and comparison semantics:**

- Results are grouped by ledger sequence. Each ledger group reports its own operation counts, transaction counts, and percentage shares.
- When multiple ledger artifacts are supplied, a comparison section aggregates all ledgers using the same counting rules, so cross-ledger totals are the sum of per-ledger operation counts and distinct transaction counts (transaction hashes are unique per ledger).
- Ledger artifacts that cannot be decoded are reported as diagnostics and excluded from aggregates rather than silently dropped.

**Filtering behavior:**

- `--type <operationType>` (repeatable) restricts the report to the selected operation types. Percentages are recalculated over the filtered operation population.
- `--ledger <sequence>` (repeatable) restricts the report to the selected ledger sequences.
- Filters may be combined; filtered-out operations are not counted in totals or percentages.

**Mixed-operation transactions:** transactions containing more than one distinct operation type are identified and counted in a dedicated section, so multi-operation transactions can be distinguished from single-type transactions.

**Unsupported and undecodable operations:** operation types not recognized by the current decoder, and malformed or incomplete XDR, are reported explicitly with actionable diagnostics (including the source file and transaction index where available). Unsupported operations are never assigned a fabricated classification and are excluded from type-specific counts while still being reported.

**Optional transaction hash references:** with `--include-tx-hashes`, selected operation records include the transaction hash reference. Hashes are omitted by default.

**Deterministic output:** operation types are sorted by operation count (descending) then by type name, and ledger groups are sorted by ledger sequence, so human-readable and JSON output are stable across runs for identical input.

**JSON output structure:**

```json
{
  "ok": true,
  "data": {
    "sources": ["./fixtures/ledger-1.xdr"],
    "totals": {
      "ledgerCount": 1,
      "transactionCount": 4,
      "operationCount": 9
    },
    "operationTypes": [
      {
        "type": "payment",
        "operationCount": 5,
        "transactionCount": 3,
        "percentage": 55.56
      }
    ],
    "ledgers": [
      {
        "sequence": 50000000,
        "transactionCount": 4,
        "operationCount": 9,
        "operationTypes": []
      }
    ],
    "mixedOperationTransactions": [
      { "transactionIndex": 1, "operationTypes": ["payment", "change_trust"] }
    ],
    "unsupported": [],
    "diagnostics": []
  }
}
```

This report focuses on operation type distribution only; it does not analyze operation results, operation ordering, or asset flows.

### CLI Behavior
- [Exit codes](docs/exit-codes.md) for scripts and CI, including `--fail-on`
- [Configuration profiles](docs/config-profiles.md) for switching between networks
- [Execution profiling](docs/execution-profiling.md) with `--profile`
- [Shell completion](docs/shell-completion.md) for Bash, Zsh and Fish
### Local Network Integration Tests

Run the inspector against a disposable Stellar network on your own machine instead of public endpoints (requires Docker):

```bash
npm run local-net -- test --managed
```

This starts Stellar Core, Horizon, Soroban RPC and Friendbot, runs the integration scenarios, and removes the network again. See [docs/local-integration-testing.md](./docs/local-integration-testing.md) for configuration, exit codes and limitations.

### Options
- `-j, --json`: Return raw JSON instead of formatted CLI tables (great for shell pipelines).
- `-o, --output <path>`: Save inspection output directly to a file (JSON or Markdown).
- `-v, --verbose`: Turn on debug logging.

## Timeouts

Every Horizon and Soroban RPC request (both direct HTTP calls and the Stellar SDK clients) uses one shared timeout policy with three independent deadlines:

| Deadline | Option | Default | Meaning |
| --- | --- | --- | --- |
| Connect | `--connect-timeout` | `10s` | Time to establish the connection and receive response headers. For SDK clients this is enforced on the socket connect phase itself. |
| Response | `--response-timeout` | `30s` | Time for a **single** request, from sending it until its body has been fully read. |
| Overall | `--overall-timeout` | `120s` | Time for the **whole command**, shared by every request and page it makes. It is never restarted per request, so paginated and multi-request commands stop when the budget is spent. |

Values are durations: `5000` or `5000ms` (milliseconds), `30s`, `2m`. Zero, negative, non-numeric and absurdly large values are rejected with an error that names the offending option.

```bash
# Global defaults (before the command name)
stellar-api-inspector --response-timeout 10s --overall-timeout 2m operations --horizon https://horizon.stellar.org

# Command-level override (after the command name) for a long range
stellar-api-inspector ledgers 1000 1200 --overall-timeout 5m
```

**Precedence** (highest first): command-level flag, global flag, environment variable (`STELLAR_INSPECTOR_CONNECT_TIMEOUT`, `STELLAR_INSPECTOR_RESPONSE_TIMEOUT`, `STELLAR_INSPECTOR_OVERALL_TIMEOUT`), built-in default. `compare-endpoints` keeps its `-t, --timeout <duration>` flag, which sets both the connect and response timeout per request; without it the command keeps its historical 10s per-request limit unless you configured a global timeout.

**Behaviour**

- When a deadline passes, the in-flight request is aborted (and its connection released), and the command fails with a distinct timeout error such as `Timeout (response): "operations" at https://horizon.example.org/operations exceeded the response timeout of 30000ms after 30002ms`. Timeouts are never reported as HTTP, RPC or connection errors. Programmatically they are `TimeoutError` instances (`code: 'TIMEOUT'`, with `kind`, `limitMs`, `elapsedMs`, `operation`, `endpoint`).
- Diagnostics include only the endpoint origin and path. Credentials in URLs, query strings, headers, request bodies and long opaque path segments (API keys) are never included.
- Commands that probe optional data (health checks, RPC inspection) still report an unreachable/slow endpoint as offline, with the timeout message as the reason. If the overall deadline is exhausted part-way through, the command fails rather than presenting partial data as complete.
- There are no retries; a timed-out request is not repeated. Note that for `tx-test`, a submission that times out may still have reached the network.

## Concurrency

Every Horizon and Soroban RPC request (direct HTTP calls and the Stellar SDK clients) passes through one shared concurrency manager. It limits how many requests are **in flight at the same time**; it does not measure throughput, retry, or back off on rate limits.

| Pool | Option | Environment variable | Default |
| --- | --- | --- | --- |
| Horizon | `--horizon-concurrency <n>` | `STELLAR_INSPECTOR_HORIZON_CONCURRENCY` | `6` |
| Soroban RPC | `--soroban-concurrency <n>` | `STELLAR_INSPECTOR_SOROBAN_CONCURRENCY` | `4` |
| Both | `--concurrency <n>` | `STELLAR_INSPECTOR_CONCURRENCY` | - |

The two pools are independent: a saturated Horizon pool never delays Soroban RPC calls. Values must be whole numbers from `1` to `256`; use `1` to run requests strictly one at a time. Invalid values are rejected before the command runs, with an error that names the offending flag or variable (for example `Invalid --horizon-concurrency value "0". It must be at least 1; ...`) and exit code 1.

```bash
# Global setting (before the command name)
stellar-api-inspector --horizon-concurrency 2 health https://a.example https://b.example https://c.example

# Command-level override (after the command name)
stellar-api-inspector ledgers 1000 1200 --concurrency 1
```

**Precedence** (highest first): command-level flag, global flag, environment variable, built-in default. Within one layer, a pool-specific option (`--horizon-concurrency`, `--soroban-concurrency`) beats the shared `--concurrency` / `STELLAR_INSPECTOR_CONCURRENCY`.

**Behaviour under high request volume**

- Independent requests (batch health checks, `compare-endpoints`, per-transaction enrichment of account activity, contract + network inspection) run concurrently until the pool's limit is reached.
- When the limit is reached, further requests wait in a first-in-first-out queue and start as soon as a slot frees up. No request is ever dropped or reordered out of the queue.
- Time spent queued counts against the **overall** deadline (`--overall-timeout`); the connect and response timers only start once the request actually begins. A request still queued when the overall deadline passes fails with an overall `TimeoutError` and is never sent.
- `Ctrl+C` removes every queued request without sending it; in-flight requests are aborted as described under Cancellation.
- A slot is held for exactly one request and is released when it succeeds, fails (HTTP, network, or timeout), or is cancelled. Slots are never held while waiting for another slot, so the manager cannot deadlock. For `fetch`-based calls a non-2xx response releases its slot as soon as headers arrive.
- Workflows with real dependencies (e.g. look up a value, then use it in the next request) stay sequential because the later request is only issued after the earlier one returns; the limit only affects requests that are independent of each other.
- Single-request commands are unaffected: one request never waits on an idle pool.
- Lower the limits (e.g. `--concurrency 2`) for rate-limited public endpoints or small machines; raise them for your own infrastructure. A very large batch with a small limit takes proportionally longer, so raise `--overall-timeout` accordingly.

For library use, `src/utils/concurrency.ts` also exports `mapConcurrent` (ordered results, optional in-flight cap) and `runDependentTasks` (tasks with explicit `dependsOn`; independent tasks run concurrently, dependents only after their dependencies succeed, cycles rejected up front).

## Cancellation (Ctrl+C)

Long-running commands (paginated Horizon reads, ledger ranges, multi-endpoint health/compare, Soroban RPC calls) can be interrupted safely with `Ctrl+C` (`SIGINT`), `SIGTERM`, or `SIGBREAK` on Windows.

On the first interruption the CLI:

1. prints one `[CANCELLING]` line and stops scheduling new requests or pages;
2. aborts every in-flight HTTP/RPC request (Horizon and Soroban SDK clients included) so its connection is released;
3. closes command-owned resources (streams, sockets, temp files) exactly once;
4. reports that the run is **incomplete** and exits with code **130**.

Further interruptions while it is stopping are acknowledged and ignored; cleanup never runs twice. If a step cannot stop within 5 seconds the process exits anyway with code 130, and the report says so.

| Exit code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Failure |
| `130` | Cancelled (any interruption source). Never `0`. |

**Partial results.** Work that finished before the interruption is preserved but is never presented as a finished report:

- `--json` prints a single envelope instead of the usual result: `{ "ok": false, "status": "cancelled", "complete": false, "reason": "...", "code": 130, "partial": { ... } }`. `partial` holds what was collected (for example `operations` and `pagesCompleted`; for `ledgers`, the raw ledgers fetched; for `health`/`compare-endpoints`, only endpoints that finished *before* the interruption, never aborted ones reported as "offline"). Aggregate statistics are never computed from an incomplete range.
- Text mode prints no report, only a `[CANCELLED] ... INCOMPLETE` notice on stderr with the counts collected.
- `--output <file>` is not written for an interrupted run.

**Limitations**

- Parsing a single XDR envelope (`decode`) is synchronous and atomic. An interruption is honoured as soon as it finishes, between rendering steps.
- A DNS lookup already in progress finishes (or hits the grace limit) before the process exits.
- `tx-test`: a submission interrupted in flight may still have reached the network.
- On Windows, one process cannot deliver `SIGINT`/`SIGTERM` to another gracefully (Node terminates it abruptly). Press `Ctrl+C` in the console, or send `{ "type": "stellar-inspector:cancel" }` over the IPC channel of a child process started with `stdio: [..., "ipc"]`.

Programmatic use: `src/utils/cancellation.ts` exports `getCancellation()` (`signal`, `cancel()`, `trackResource()`, `runCleanup()`), `throwIfCancelled()`, `checkpoint()`, `mapCancellable()` and `CancellationError`. The timeout layer relays the signal into every request automatically.

## Plugins

Extend the CLI with custom read-only diagnostic commands. Plugins are loaded only when you explicitly install them:

```bash
stellar-api-inspector plugin install ./examples/plugins/ledger-lag/stellar-plugin.json
stellar-api-inspector plugin list
stellar-api-inspector ledger-lag --max-age 30
stellar-api-inspector plugin remove ledger-lag
```

See the [Plugin Guide](docs/PLUGINS.md) for the manifest format, plugin API, compatibility rules and removal.

## Contributing

We welcome contributions! Please see [CONTRIBUTING.md](./CONTRIBUTING.md) for details on code style, testing, and how to pick up open issues from our roadmap.

## License

This project is licensed under the MIT License - see the [LICENSE](./LICENSE) file for details.
