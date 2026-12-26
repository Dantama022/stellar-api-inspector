# Transaction Set Previous Ledger Reference

`tx-set-previous-ledger <input> [--expected-hash <hex>] [--json]`

Extracts the previous-ledger hash from transaction set XDR, offline. The input is a file, `-` for stdin, or inline XDR, in base64 or hexadecimal.

## Supported formats

| Format | Version | Reference |
|---|---|---|
| `TransactionSet` (legacy) | Unversioned, reported as 0 | `previousLedgerHash` |
| `GeneralizedTransactionSet` | 1 | `v1TxSet.previousLedgerHash` |
| `GeneralizedTransactionSet` | Other | Reported as `unsupported`; nothing is extracted |

In both supported formats, the reference is the hash of the ledger the set was built on. The hash does not reveal that ledger's sequence number, so none is reported.

`decoded` shows how much of the input was read:

- `full`: the whole set was decoded.
- `reference-only`: a version 1 set contains a variant that the installed Stellar SDK cannot decode, such as a newer phase type. The hash is read from its fixed position after the version, and the rest of the set is not validated.
- `none`: the version is not supported.

## Comparison

`--expected-hash` must be 64 hexadecimal characters. `comparison` is `match`, `mismatch`, `unavailable` or `not-requested`. The command exits with code 1 on a mismatch, an unavailable reference or invalid input.
