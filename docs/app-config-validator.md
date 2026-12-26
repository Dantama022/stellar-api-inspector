# Stellar Application Integration Configuration Validator (ISSUE-409)

Validates a Stellar application integration configuration file for completeness, internal consistency, and common safety problems — without modifying the file or making live network requests (unless explicitly requested).

---

## Usage

```
stellar-api-inspector validate-config <file> [options]
```

| Option | Description |
|---|---|
| `--profile <profile>` | Validation profile: `minimal`, `horizon`, `soroban`, `full` (default: `minimal`, or value set inside the config) |
| `--check-reachability` | Perform HTTP HEAD checks against configured endpoint URLs. Disabled by default. |
| `-j, --json` | Output raw JSON |
| `-o, --output <path>` | Save output to file |

### Examples

```
# Validate with default (minimal) profile
stellar-api-inspector validate-config myapp.json

# Validate requiring Horizon and Soroban endpoints
stellar-api-inspector validate-config myapp.json --profile full

# Validate and also check that endpoints are reachable
stellar-api-inspector validate-config myapp.json --check-reachability

# Machine-readable output
stellar-api-inspector validate-config myapp.json --json
```

---

## Configuration file format

Configuration files must be JSON objects. Single-line `//` comments are stripped before parsing.

```jsonc
{
  // Optional: sets the app name shown in the report header
  "appName": "My Stellar App",

  // "mainnet", "testnet", or "futurenet"
  "network": "testnet",

  // Must be consistent with network when both are set
  "networkPassphrase": "Test SDF Network ; September 2015",

  // Horizon base URL
  "horizonUrl": "https://horizon-testnet.stellar.org",

  // Additional / fallback Horizon URLs
  "horizonUrls": [],

  // Soroban RPC endpoint
  "sorobanRpcUrl": "https://soroban-testnet.stellar.org",

  // Additional / fallback Soroban RPC URLs
  "sorobanRpcUrls": [],

  // Application account public key
  "accountId": "GABC...XYZ",

  // Additional account identifiers
  "accountIds": [],

  // Asset references: "native" or "CODE:ISSUER"
  "assets": ["USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"],

  // Base fee in stroops (minimum 100)
  "baseFee": 100,

  // Transaction timeout in seconds
  "timeoutSeconds": 30,

  // Memo type: "none", "text", "id", "hash", "return"
  "memoType": "none",

  // Override which validation profile applies to this file
  "profile": "full"
}
```

---

## Validation profiles

Profiles control which fields are required. Optional fields are always validated when present but never reported as missing.

| Profile | Required fields |
|---|---|
| `minimal` | None — only validates values that are present |
| `horizon` | `network` or `networkPassphrase`, `horizonUrl` |
| `soroban` | `network` or `networkPassphrase`, `sorobanRpcUrl` |
| `full` | `network` or `networkPassphrase`, `horizonUrl`, `sorobanRpcUrl` |

---

## Validation rules

### Network

- `network` must be `mainnet`, `testnet`, or `futurenet` (custom values produce a warning).
- When both `network` and `networkPassphrase` are set, they must be consistent.
- Endpoint URLs are cross-checked against the declared network — testnet-looking URLs paired with `mainnet` are flagged as errors.

### Endpoint URLs

- Must be valid HTTP or HTTPS URLs with a hostname.
- Reachability (HTTP HEAD) is checked only when `--check-reachability` is passed.

### Account identifiers

- Must be valid Stellar public keys: start with `G`, 56 characters, base32 alphabet.
- Values that look like Stellar secret keys (`S…`) in public key fields are reported as errors.

### Asset identifiers

- Must be `"native"` or `"CODE:ISSUER"` where `CODE` is 1–12 characters and `ISSUER` is a valid public key.

### Transaction settings

- `baseFee` must be a non-negative number; values below 100 stroops produce a warning.
- `timeoutSeconds` must be a positive number; values above 600s produce an info notice.
- `memoType` must be one of: `none`, `text`, `id`, `hash`, `return`.

### Sensitive fields

- Fields whose names suggest sensitive values (secret, seed, private, token, password, auth, key) are flagged with a warning if they contain non-empty string values. Their content is never logged.

---

## Finding levels

| Level | Meaning |
|---|---|
| `error` | The configuration is incorrect or would cause failures. Exits with code 1. |
| `warning` | The configuration may work but has a potential problem or risk. |
| `info` | An optional recommendation or unusual setting worth noting. |

---

## Limitations

- DNS and endpoint reachability checks are disabled by default; use `--check-reachability` to enable.
- The validator inspects configuration structure only. It does not verify that accounts or assets exist on-chain.
- Sensitive field detection is name-based; fields with unusual names that contain secrets will not be automatically detected.
- The validator reads the file but never writes to it.
