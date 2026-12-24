# Sequence Number Encoding Inspection

`stellar-inspector inspect-sequence-number [value] [--account-json <file|->] [--envelope <xdr>] [--json]`
shows the exact integer value of a Stellar sequence number, its 64-bit hexadecimal form, and the XDR
bytes that encode it. It is offline and read-only. It does not evaluate sequence gaps, queue
behaviour or account readiness (see `sequence-audit` and `sequence-queue-audit` for those).

Exactly one source is required:

| Source | Example | What is read |
| --- | --- | --- |
| Literal | `inspect-sequence-number 9223372036854775807` | The value as given |
| Account response | `inspect-sequence-number --account-json account.json` | The `sequence` field of a Horizon account response |
| Envelope | `inspect-sequence-number --envelope AAAAAgAA...` | The transaction's sequence number. For a fee bump, the inner transaction's sequence. |

## Input rules

- **Decimal:** an optional leading `-`, then `0` or a digit string with no leading zeros, separators or
  `+` sign. `007`, `+1`, `1.5` and `1e3` are rejected.
- **Hexadecimal:** `0x` followed by 1 to 16 hex digits. The digits are the 64-bit two's-complement
  bit pattern, so `0xffffffffffffffff` is `-1` and `0x8000000000000000` is `-9223372036854775808`.
  This matches the bytes printed for the value.
- **Range:** values must lie in the signed 64-bit range `[-9223372036854775808, 9223372036854775807]`.
  Anything outside it is rejected with the range in the message.
- **Negative values** are accepted because the XDR type is signed. They are flagged with a warning,
  since account sequence numbers are not expected to be negative on the ledger.
- **Account JSON:** the `sequence` field must be a decimal string, as Horizon returns it. A JSON number
  is accepted only if it is a safe integer. A larger JSON number is rejected, because `JSON.parse`
  has already rounded it.

## Output

The text output has four parts:

- **SDK integer:** the application-level value, as the SDK exposes it. This is a decimal string,
  such as `Account.sequenceNumber()` and `Transaction.sequence`.
- **Hex (64-bit):** `0x` plus 16 digits. This is the two's-complement form.
- **XDR int64 bytes:** the raw XDR encoding, 8 bytes, big-endian, two's complement. The base64 form
  is also shown. These are the bytes that appear inside a `TransactionEnvelope`.
- **Round-trip decode:** the emitted bytes are decoded again with the SDK and must give the same
  decimal value. `MISMATCH` would indicate an encoding fault.

The `--json` output is `{ "ok": true, "data": ... }`. Every sequence value in it is a string, including
`sdk.value`, `hex` and `xdr.bytesHex`. Errors are `{ "ok": false, "error": { "message": ... } }` and the
exit code is 1.

## Encoding rules

- A sequence number is an XDR `SequenceNumber`, which is a typedef of `int64`.
- `int64` is 8 bytes, big-endian, two's complement. Zero is `0000000000000000`. The largest value is
  `7fffffffffffffff`. `-1` is `ffffffffffffffff`.
- The bytes are produced by the SDK's `xdr.Int64` type. No custom serializer is used.

## Cross-language precision

- **Use strings for sequence values.** JavaScript `Number` is exact only to `Number.MAX_SAFE_INTEGER`
  (2^53 - 1 = `9007199254740991`). Sequence numbers above that lose precision if they pass through a
  `Number`. The output field `withinJsSafeInteger` reports this.
- **Other languages.** Use an arbitrary-precision or 64-bit signed integer type, and parse the decimal
  string rather than a JSON number. Go and Rust `int64`, Python `int`, and Java `long` all hold the
  full range.
- **JSON parsers.** Many parsers turn JSON numbers into doubles. Horizon sends sequence numbers as
  strings to avoid this. Keep them as strings when you re-serialize them.
- **Hex is for display.** The hex form is a 64-bit pattern. Reading it as an unsigned value gives a
  different number for negative inputs, so compare the decimal values, not the hex.
