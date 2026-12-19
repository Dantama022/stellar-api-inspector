# Transaction Fee Estimator (ISSUE-315)

Command: `freezyyy-fee-estimate <envelopeXdr...> [--base-fee N] [--soroban-resource-fee N] [--horizon URL] [-n network] [--json]`

Classic minimum = base fee x operations (+1 operation charge for fee-bump envelopes). Default base fee is 100 stroops (assumption, overridable). Amounts shown in stroops and XLM.

Soroban envelopes (invokeHostFunction, extendFootprintTtl, restoreFootprint) are not priced with the classic formula alone: the resource fee must come from simulation output via `--soroban-resource-fee`; otherwise the estimate lists the missing input. This tool does not run simulation itself.

`--horizon` adds observed `fee_stats` shown separately from calculated minimums. Estimates are never guaranteed inclusion fees; nothing is submitted. Multiple envelopes are compared lowest-first. Note: PR #450 overlaps (`estimate-tx-fee`); this implementation is independent.
