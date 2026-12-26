# Soroban Event Decoding Profiles

`soroban-event-profile <events> --profile-file <path> [--profile <name>] [--json]`

Decodes contract events using types that you define. `<events>` is a JSON file, or `-` for stdin, with one event, a list of events, or a saved RPC `getEvents` response.

## Profile files

```yaml
version: 1
profiles:
  - name: transfer
    contractId: C...        # optional if eventName is set
    eventName: transfer     # optional if contractId is set
    topics:
      - name: event
        type: symbol
      - name: from
        type: address
      - name: to
        type: address
    data: i128
```

`name`, `topics` and `data` are required. `eventName` is compared with the first topic, which must be a symbol or string. The same structure can be written in JSON.

YAML support is limited to block mappings, block lists, comments, and single-line plain or quoted values. Flow syntax (`[]`, `{}`), anchors, tags and multi-line strings are rejected. Use JSON if you need more.

## Types

- **Basic:** `bool`, `void`, `error`, `u32`, `i32`, `u64`, `i64`, `timepoint`, `duration`, `u128`, `i128`, `u256`, `i256`, `bytes`, `string`, `symbol`, `address`
- **`any`:** decodes the value without checking its type
- **Composite:** an object with exactly one of these fields:

| Field | Value | Example |
|---|---|---|
| `vec` | Item type | `vec: u32` |
| `option` | Type used when the value is not void | `option: address` |
| `tuple` | List of types | `tuple:` followed by a list |
| `map` | `key` and `value` types | `map:` with `key: symbol` and `value: i128` |
| `struct` | Field names and types | `struct:` with `amount: i128` |

Integers of 64 bits or more are shown as strings, and bytes as hexadecimal. Maps are shown as lists of `key` and `value`, because their keys need not be strings.

## Results

Every topic and the data are decoded separately, and `original` always holds the encoded value.

| Event status | Meaning |
|---|---|
| `decoded` | Every part matches the profile. |
| `partial` | Some parts match. |
| `failed` | No part matches. |
| `no-match` | No profile applies to the event. |
| `ambiguous` | Several profiles apply. Use `--profile` to choose one. |

If several profiles apply, those with the same number of topics as the event are preferred. The command exits with code 1 unless every event is `decoded`.

## Limitations

A profile is what you expect, not verified contract metadata. A matching type does not prove what a value means. Values that the installed Stellar SDK cannot decode are reported as `malformed`.
