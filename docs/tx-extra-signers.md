# Transaction Extra Signer Cross-Reference

`tx-extra-signers <input> [--account-file <path> | --horizon-url <url>] [--json]`

Compares the extra signers required by a transaction's V2 preconditions with the signer entries of its source account.

The input is a file, `-` for stdin, or inline base64 envelope XDR. A saved Horizon transaction response with `envelope_xdr` also works. For fee-bump envelopes, the inner transaction and its source account are used.

Account data comes from a saved Horizon account response (`--account-file`) or from Horizon (`--horizon-url`). Without either, every comparison is inconclusive.

## Comparison rules

Keys are compared in StrKey form: `G...` (Ed25519), `T...` (pre-authorized transaction), `X...` (hash-X) and `P...` (signed payload). Hexadecimal hashes in account data are interpreted using the entry's declared type. A signed payload does not match its plain Ed25519 public key.

| Result | Meaning |
|---|---|
| `matched` | One account signer entry has the required key. |
| `missing` | All entries were comparable and none has the required key. |
| `ambiguous` | Several entries have the key, or the matching entry's declared type conflicts with it. |
| `inconclusive` | Account data is unavailable or for another account, or no match was found and some entries could not be compared. |

The command exits with code 1 on invalid input or when any result is ambiguous or inconclusive.

## Limitations

- A match does not show that the signer has signed. Attached signatures are counted, not verified.
- Extra signers do not have to be signers of the source account, so `missing` does not by itself make a transaction invalid.
- Account signers can change. Results apply only to the inspected account data.
- Weights are shown but not evaluated against thresholds.
