# protocol-upgrade-timeline

`stellar-inspector protocol-upgrade-timeline <start> <end> [-h <horizon>] [--input <file|->] [--release-metadata <file>] [--max-range <n>] [--json] [-o <file>]`

Builds a chronological timeline of protocol-version changes recorded in ledger headers across an inclusive ledger range (ISSUE-336).

## Input sources

- **Online (default):** pages through the Horizon `/ledgers` endpoint in ascending order from `<start>` to `<end>` using `-h/--horizon`. Horizon paging tokens are ledger IDs (`sequence << 32`), so the cursor is derived from the start sequence. Any failed page aborts the command rather than producing a partial timeline.
- **Offline (`--input`):** reads previously exported ledger header records from a file, or stdin with `-`. Horizon is not contacted. Accepted formats:
  - a JSON array of records, or a Horizon `/ledgers` page (`{"_embedded":{"records":[...]}}`);
  - each record carries either `sequence` and `protocol_version` (Horizon field names), or `header_xdr`, a base64 `LedgerHeader`. `header_xdr` is decoded with the Stellar SDK definitions; when `sequence` is also present it must match `ledgerSeq`.
  - NDJSON, hex XDR and per-ledger file sets are not supported.

Both sources feed the same analysis, so equivalent inputs produce identical segments, transitions and coverage. Only the `source` block differs.

## Output

- **Segments:** runs of consecutive observed ledgers that share one protocol version. A gap in the observed ledgers always starts a new segment.
- **Transitions:** one per change between adjacent segments.
  - `confirmed`: the ledgers on both sides are contiguous. `transitionSequence` is the first ledger observed on the new version. The previous ledger is observed on the old version.
  - `unresolved`: missing ledgers separate the two sides. `transitionSequence` is `null`, and `lastSequenceOnFromVersion` / `firstSequenceOnToVersion` bound the true transition. Intermediate upgrades inside the gap cannot be excluded.
  - Two segments with the same version separated by a gap are not a transition.
- **Coverage:** requested and observed ledger counts, missing ranges, duplicates, conflicting duplicates (excluded from the analysis), invalid and out-of-range records, out-of-order input, coverage ratio and a `complete` flag.
- **Warnings:** actionable diagnostics for invalid records, conflicts, unresolved transitions and decreasing protocol versions.
- **Release metadata (optional):** see below. Each transition's `releaseMetadata` is `null` unless a dataset was supplied and contains that version.

The command exits with status `0` when the analysis completes, even if coverage is partial. Check `coverage.complete` in the output.

## Release metadata enrichment

`--release-metadata <file>` loads a local reference dataset. No dataset is bundled. The file must contain:

```json
{
  "source": "where the metadata came from",
  "datasetVersion": "label of this dataset revision",
  "releases": [
    { "protocolVersion": 21, "name": "optional", "coreVersion": "optional", "releasedAt": "optional ISO date" }
  ]
}
```

Each enriched transition carries `source` and `datasetVersion` alongside the values, so provenance stays attached. Observed fields (`fromProtocolVersion`, `toProtocolVersion`, sequences) always come from ledger headers.

## Examples

```bash
# Online, bounded range
stellar-inspector protocol-upgrade-timeline 57000000 57000100 -h https://horizon.stellar.org

# Offline, from an exported Horizon page or header array
stellar-inspector protocol-upgrade-timeline 100 400 --input exported-headers.json --json

# Offline, with local release metadata
stellar-inspector protocol-upgrade-timeline 100 400 --input - --release-metadata releases.json < headers.json
```

## Limitations

- The range is capped at 1000 ledgers by default (`--max-range`).
- Horizon retention limits apply. Ledgers outside what Horizon retains show as missing.
- Protocol values come from the record data as supplied. Core binary, transaction protocol compatibility and upgrade readiness are not assessed.
- Protocol versions are assumed to be non-negative integers. A decrease is reported as a warning, not an error.
