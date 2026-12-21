# Ledger Header Hash-Chain Continuity

`ledger-hash-chain <inputs...> [--starting-hash <hex>] [--json]`

Checks offline that each supplied ledger header references the hash of the header before it.

## Input

Each input is a file, `-` for stdin, or inline XDR. Files hold either one base64 or hexadecimal XDR value per line, or JSON: a record, an array of records, a Horizon ledgers page, or an RPC `getLedgers` response. Records use `header_xdr` or `headerXdr`, with an optional `hash`.

`LedgerHeader` and `LedgerHeaderHistoryEntry` XDR are supported.

## Method

1. Decode each header and calculate its hash with the Stellar SDK (SHA-256 of the `LedgerHeader` XDR).
2. Sort headers by ledger sequence, keeping the original input references.
3. Compare each header's `previousLedgerHash` with the calculated hash of the header for the preceding sequence.

| Relationship | Meaning |
|---|---|
| `verified` | The parent hash matches a supplied header for the preceding sequence. |
| `mismatched` | Headers for the preceding sequence were supplied, but none has this hash. |
| `inconclusive` | No header for the preceding sequence was supplied. The range is listed under `gaps`. |

Repeated sequences are listed under `duplicates` as `identical` or `conflicting`. `--starting-hash` is compared with the parent hash of the lowest supplied ledger.

The overall status is `mismatched` if a relationship, the starting hash, or a recorded hash does not match. It is `inconclusive` if there are gaps or conflicting headers, or if nothing could be compared. The command exits with code 1 unless the status is `verified`.

## Limitations

Continuity only shows that the supplied headers are linked. It does not prove that they belong to a particular network or were agreed by consensus.
