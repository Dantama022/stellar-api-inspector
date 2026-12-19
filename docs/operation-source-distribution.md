# Operation Source Distribution Report

`op-source-distribution <artifactFiles...> --network-passphrase <p> [--account <G...>] [--ledger <n>] [--json]`

Input artifacts are JSON files: `{"ledger": 123, "transactions": ["<base64 envelope XDR>", ...]}` (or an array of these).

Attribution rules:
- Effective source = the operation's explicit source if set, otherwise the transaction source (inner transaction source for fee-bump).
- Fee-bump fee payers are never counted as operation sources.
- Operation counts and distinct transaction counts are reported separately; percentage = account operations / total operations (after account filtering the total is the filtered total).
- Explicit vs inherited assignment is kept per account. Malformed envelopes are listed under `unresolved`.
- Multiple files give per-ledger results plus a combined section.
