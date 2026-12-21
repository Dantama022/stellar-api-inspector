# Ledger Entry Sponsorship Metadata

`ledger-entry-sponsorship <inputs...> [--json]`

Shows whether ledger entries name a sponsoring account, offline.

## Input

Each input is a file, `-` for stdin, or inline XDR. Files hold one base64 or hexadecimal XDR value per line, or JSON: an XDR string, a record with `xdr` and optional `extXdr`, an array of these, or an RPC `getLedgerEntries` response.

- `LedgerEntry` XDR includes the extension that holds the sponsor.
- `LedgerEntryData` XDR does not. Its status is `unavailable` unless `extXdr` is supplied.

## Statuses

| Status | Meaning |
|---|---|
| `sponsored` | The entry names a sponsoring account. |
| `not-sponsored` | The extension is absent, or present without a sponsor. |
| `unavailable` | The input does not include the extension, so sponsorship is unknown. |
| `unsupported` | The installed Stellar SDK does not support the entry type or variant. |
| `malformed` | The XDR or the sponsoring account identifier is invalid. |

One unsupported or malformed entry does not stop the others from being inspected, but the command then exits with code 1.

## Supported entry types

All entry types defined by the installed SDK are decoded: account, trustline, offer, data, claimable balance, liquidity pool, contract data, contract code, config setting and TTL. Only the first five can be sponsored, as shown by `sponsorable`.

For account entries, `accountMetadata` also shows the sponsorship counters and signer sponsors when the account has that extension.

## Limitations

Missing metadata does not indicate an invalid entry. Reserves and complete sponsorship relationships are not calculated.
