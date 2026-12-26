# Operation Source Account Resolution

`tx-op-source-accounts <input> [--json]`

Shows the effective source account of every operation in a transaction envelope, offline. The input is a file, `-` for stdin, or inline XDR, in base64 or hexadecimal.

## Rules

| Resolution | Meaning |
|---|---|
| `explicit` | The operation declares its own source account. |
| `inherited` | The operation declares none, so it uses the transaction source account. |
| `unresolved` | The declared account could not be represented. `issue` explains why. |

An operation that explicitly declares the transaction source account is still `explicit`.

In a fee-bump envelope, operations inherit the **inner transaction's** source account. The fee payer is reported separately as `feeSource`.

Muxed accounts (`M...`) are shown as encoded, with the underlying `G...` account in `effectiveAccountId`.

## Supported formats

V0, V1 and fee-bump transaction envelopes. The whole envelope must be decodable by the installed Stellar SDK. The command exits with code 1 on invalid input or an unresolved source.

Signatures, signers and thresholds are not checked.
