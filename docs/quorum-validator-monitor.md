# quorum-validator-monitor

`stellar-api-inspector quorum-validator-monitor --quorum-file <path> --observations-file <path> [--json] [--output <path>]`

Evaluates validator participation and quorum availability using supplied quorum set configuration and observation snapshots. It compares observed validator activity against configured quorum slices, computes per-validator participation rates, and reports whether each slice retains sufficient active validators to meet its threshold.

The command accepts a JSON file of quorum slice definitions (`QuorumSlice[]`) and a JSON file of observation window entries (`ValidatorObservation[]`). Validators in a configured slice but absent from the observation snapshot are flagged as unknown rather than failed. A slice is considered degraded when fewer than its threshold number of validators appear active in the window.

**Limitations:** Observed activity is not equivalent to consensus voting. Quorum intersection and static structural analysis are not performed. Participation rates reflect the supplied snapshot only and may not represent current network state.
