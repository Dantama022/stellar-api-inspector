# Account Signer Key Type and Weight Inspector

```
stellar-api-inspector signer-keys <account> [-h <horizon-url>] [-f <account.json>] [-j] [-o <path>]
```

Read-only. Lists each signer on an account with its classified key type, encoded key, and weight, and decodes the supported representations into metadata. Threshold and quorum analysis are out of scope and are not performed.

- `<account>` — the account's `G...` account ID.
- `-f, --file` — inspect a saved Horizon account response instead of querying Horizon (offline).

Live mode loads the account through the Horizon SDK. Offline mode needs no network access. Both modes use the same parser, so equivalent account data produces the same signer entries.

## Supported signer types

| Horizon `type` | Key type | Encoded key | Decoded metadata |
|---|---|---|---|
| `ed25519_public_key` | Ed25519 public key | `G...` strkey | Public key (validated with the SDK's `StrKey`). |
| `preauth_tx` | Pre-authorized transaction hash | 64 hex characters | Hash as lowercase hex. The transaction it commits to is not recovered or checked. |
| `sha256_hash` | Hash-X | 64 hex characters | Hash as lowercase hex. The preimage is not recovered or checked. |
| `ed25519_signed_payload` | Signed payload | `P...` strkey | Signer public key, payload length, and payload hex. The strkey checksum is verified. |

Any other `type` is reported as `unknown (<type>)` with the key shown as-is. It does not fail the inspection.

## Status values

Each signer has one status:

- `decoded` — the declared type and encoded key agree, and the key was decoded.
- `unknown` — the declared type is not supported by this inspector. The key is reported unchanged.
- `malformed` — the declared type is supported, but the key is invalid for it (for example, a non-hex value for a hash signer). Weight problems are listed as issues on the signer.

The report status is `error` when any signer is malformed or the response describes another account, `warning` when a signer has an unknown type, `ok` otherwise, and `inconclusive` when the account could not be loaded or has no readable signers array.

## Output

- **Human-readable**: overview, signer counts by key type, a signer table (key type, encoded key, weight, status), per-signer details, and diagnostics.
- **JSON** (`-j`): `{ "ok": true, "data": { ... } }` where each entry in `data.signers` has `index`, `declaredType`, `keyType`, `encodedKey`, `weight`, `sponsor`, `status`, `decoded`, and `issues`.

## Limitations

- Pre-authorized and hash-X values are one-way hashes. They are displayed as hex only and are never reversed or matched against transactions or preimages.
- Weights are displayed as configured. They are not compared against account thresholds; use the signer threshold audit for that.
- Signed payload decoding is implemented in this inspector from the strkey format (version byte `15 << 3`, CRC-16/XMODEM checksum). It does not depend on a dedicated SDK helper.
- No secret keys are requested, parsed, displayed, or logged.
