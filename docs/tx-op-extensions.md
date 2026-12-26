# Operation Extension and Sponsorship Metadata

`tx-op-extensions <input> [--json]`

Reports extension fields and sponsorship metadata in a transaction's operations, offline. The input is a file, `-` for stdin, or inline envelope XDR (V0, V1 or fee-bump), in base64 or hexadecimal. For fee-bump envelopes, the inner transaction is inspected.

## Operation extensions

| Status | Meaning |
|---|---|
| `absent` | The operation type defines no extension field. |
| `empty` | The extension is present with discriminant 0, which carries no data. |
| `unsupported` | The installed Stellar SDK does not define the discriminant. |

Only `extendFootprintTtl` and `restoreFootprint` operations have an extension field, and only discriminant 0 is defined for it.

The transaction's own extension is reported as context: discriminant 0 (`empty`) or 1 (`recognized`, Soroban transaction data).

## Sponsorship metadata

| Operation | Reported fields |
|---|---|
| `beginSponsoringFutureReserves` | Sponsored account |
| `endSponsoringFutureReserves` | None; the operation carries no data |
| `revokeSponsorship` | The target ledger key, or the account and signer key |

Sponsorship ownership, reserve liability and authorization are not inferred.

## Unsupported variants

If the SDK cannot decode an envelope because of an unknown variant, `decoded` is `partial`. Operations before that variant are reported normally. An unsupported operation has no known length, so later operations are listed as `not-inspected`.

Newer protocol versions can add variants to Soroban transaction data. In that case all operations are still reported, and only the transaction extension is `unsupported`.

The command exits with code 1 on invalid input or a partial result.
