# SDK Transaction Serialization Compatibility (ISSUE-402)

Checks that every `stellar-base` version in the support matrix decodes and re-encodes
a curated set of transaction envelopes without changing them. It runs offline: no
transaction is signed, submitted, or fetched from a network.

## Running

The suite runs as part of `npm test` (`tests/sdk-serialization-compat.test.ts`), with
one test per fixture × SDK version so a CI failure names both. The same checks are
available as a command with machine-readable output:

```bash
stellar-api-inspector sdk-serialization-compat            # terminal report
stellar-api-inspector sdk-serialization-compat --json     # { ok, data } for CI
stellar-api-inspector sdk-serialization-compat --fixtures my-fixtures.json
```

The command exits with `1` when any fixture is invalid, or any result is a
`mismatch` or `decode-error`.

## Support matrix

Defined in `SDK_SUPPORT_MATRIX` (`src/services/sdk-serialization-compat.ts`):

| Entry                      | Module                  | Source                                 |
| -------------------------- | ----------------------- | -------------------------------------- |
| stellar-base (installed)   | `@stellar/stellar-base` | version resolved by `@stellar/stellar-sdk` |
| stellar-base@12            | `stellar-base-v12`      | dev dependency alias, previous major   |
| stellar-base@14            | `stellar-base-v14`      | dev dependency alias, next major       |

`stellar-base` is the package that implements XDR serialization; `stellar-sdk`
re-exports it. To add a version, add an npm alias dev dependency
(`"stellar-base-vN": "npm:@stellar/stellar-base@^N"`) and a matrix entry. A matrix
module that is not installed is reported as `unavailable` and skipped.

## What is checked

For every fixture and SDK version:

1. `xdr.TransactionEnvelope.fromXDR` → `toXDR` reproduces the fixture bytes exactly,
   and the envelope type matches.
2. `TransactionBuilder.fromXDR` → `toXDR` reproduces the fixture bytes exactly.
3. The decoded structure matches `expected`: transaction hash, source (fee source for
   fee-bumps), fee, sequence, operation types, memo type and signature count.

| Status         | Meaning                                                                  |
| -------------- | ------------------------------------------------------------------------ |
| `pass`         | All checks matched.                                                      |
| `mismatch`     | Decoded, but bytes or structure differ. Details list each field.         |
| `decode-error` | The version should support every fixture feature but failed to decode.   |
| `unsupported`  | Failed to decode a feature newer than the version (see below). Not a failure. |

## Fixtures

`tests/fixtures/sdk-serialization/transactions.json` (schema `1.0.0`). Fixtures are
built from deterministic test keys (`Keypair.fromRawEd25519Seed(Buffer.alloc(32, n))`)
and signed for the Testnet passphrase; each fixture's `provenance` field records the
SDK version used to build it. They cover:

- v1, legacy v0 and fee-bump envelopes;
- payment (native, alphanum12, muxed), createAccount, changeTrust with per-operation
  source, manageSellOffer, manageBuyOffer, pathPaymentStrictSend, setOptions,
  bumpSequence, accountMerge, and invokeHostFunction;
- every memo type, version 2 preconditions (ledger bounds, min sequence, extra
  signed-payload signers), and Soroban transaction data;
- protocol 22 `createContractV2` and protocol 23 archived Soroban entries.

Fixture metadata is validated before execution (required fields, unique ids, known
envelope type and features); invalid fixtures are reported and skipped.

### Features

A fixture lists the protocol `features` it uses. `FEATURE_SUPPORT` maps each feature
to the first `stellar-base` version that can serialize it. A version below that
which fails to decode the fixture is `unsupported`; a version at or above it that
fails is a `decode-error`.

### Adding a regression fixture

When an SDK serialization defect is confirmed, add a fixture that reproduces it with
the expected (correct) values, a `description` referencing the upstream issue, and a
`provenance` describing how the XDR was produced. The affected version will then
report `mismatch` or `decode-error` until it is fixed.

## Limitations

- Only envelope serialization is covered; other XDR types (ledger entries,
  transaction results, meta) are not.
- `expected` values come from the version that built the fixture; a defect in that
  version could be captured in the fixture itself. Agreement across the matrix
  reduces, but does not remove, that risk.
- JS `stellar-base` versions only; other language SDKs are out of scope.
