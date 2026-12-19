# Signed-Payload Signer Inspection (ISSUE-334)

Read-only decoding and validation of Ed25519 signed-payload signers (`P...` strkeys).

```bash
npm run dev -- signed-payload-signer PAYLOAD_SIGNER_STRKEY --json
npm run dev -- signed-payload-signer account-response.json
curl -s https://horizon-testnet.stellar.org/accounts/G... | npm run dev -- signed-payload-signer - --json
```

## Structure

A signed-payload signer is encoded as a `P...` strkey whose body is the XDR of `SignerKeyEd25519SignedPayload` (CAP-0040):

| Field | Encoding | Constraint |
| --- | --- | --- |
| `ed25519` | 32 raw bytes | Ed25519 public key that must sign the payload |
| `payload` | XDR `opaque<64>` (4-byte big-endian length, data, zero padding to a 4-byte boundary) | 1–64 bytes |

The strkey itself uses the standard version byte for `P` (signed payload) and a CRC16-XModem checksum; the SDK's `StrKey.decodeSignedPayload` verifies both.

## Input

- A direct `P...` strkey.
- A Horizon account response (`signers` array), a bare signer array, or a single signer object. Only entries with `type: "ed25519_signed_payload"` or a `P...` key are inspected; other signer types are ignored.
- `-` reads from stdin; a path reads a file.

## Output

Each signer produces a report with three separate sections:

- `encoded`: the original `strkey`, plus the raw body as `rawHex` and `rawBase64`, and `byteLength`.
- `decoded`: `ed25519PublicKey` (G-strkey), `ed25519PublicKeyHex`, `payloadLength`, `payloadHex`, `payloadBase64`, `payloadText`, `payloadIsPrintable`.
- `validation`: `valid`, `status` (`valid` | `invalid` | `error`), and `findings` with `severity`, `code`, and `message`.

`payloadText` is set only when every character is printable (letters, numbers, punctuation, symbols, spaces). Binary or non-UTF-8 payloads leave it `null`; use `payloadHex` or `payloadBase64`. Original payload bytes are always recoverable from `payloadBase64` or `payloadHex`.

JSON mode wraps reports as `{ "ok": true, "data": { "reports": [...] } }`. The command exits with code `1` when any signer is not `valid`.

## Finding codes

| Code | Meaning |
| --- | --- |
| `EMPTY_INPUT` | No input supplied |
| `UNSUPPORTED_REPRESENTATION` | Input is not a `P...` strkey (for example a `G...` account key) |
| `INVALID_STRKEY` | Bad base32, version byte, or checksum |
| `MALFORMED_PAYLOAD_ENCODING` | Body shorter than the 36-byte header |
| `PAYLOAD_TOO_LONG` | Declared payload length exceeds 64 bytes |
| `EMPTY_PAYLOAD` | Declared payload length is 0 |
| `LENGTH_MISMATCH` | Body length does not match the declared length plus padding |
| `NONZERO_PADDING` | XDR padding bytes are not zero |
| `INVALID_XDR` | Body is not a canonical `SignerKeyEd25519SignedPayload` |
| `MISSING_KEY` | Account signer entry has no `key` |
| `NO_SIGNED_PAYLOAD_SIGNER` | Account response has no signed-payload signers |
| `INVALID_JSON` | Input starts like JSON but does not parse |
| `PRINTABLE_PAYLOAD` / `BINARY_PAYLOAD` | Informational: payload kind |

## Limitations

- Structure and encoding only. Signer weights, account thresholds, quorum readiness, and transaction signature validity are not evaluated.
- Payload bytes are treated as opaque data. They are never executed, interpreted as instructions, or used as trusted input.
- The tool never generates signatures and never handles private keys (`S...`).
- The Ed25519 key is checked for length and encoding; it is not checked to lie on the curve.
- Empty payloads are reported as invalid because a signed-payload signer requires a non-empty payload. Confirm this against the protocol version you target.
- Online fetching is not built in. Fetch the account JSON yourself (for example with `curl`) and pass it in.
