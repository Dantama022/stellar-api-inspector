# Ledger Header Previous Ledger Hash

`ledger-previous-hash <input> [--expected-hash <hex>] [--json]`

Extracts the ledger sequence and `previousLedgerHash` from one ledger header, offline. The input is a file, `-` for stdin, or inline XDR, in base64 or hexadecimal. `LedgerHeader` and `LedgerHeaderHistoryEntry` XDR are supported.

- `--expected-hash` must be 64 hexadecimal characters. `comparison` is `match`, `mismatch` or `not-requested`.
- `referenceState` is `all-zero` when the encoded hash does not identify a preceding ledger. The value is reported as encoded.
- The command exits with code 1 on a mismatch or invalid input.

This is a field-level check. A well-formed or matching hash does not prove that the ledger is authentic. To check the links between several headers, use [`ledger-hash-chain`](ledger-hash-chain.md).
