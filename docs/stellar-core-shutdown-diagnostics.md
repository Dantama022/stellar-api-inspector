# stellar-core-shutdown-diagnostics

`stellar-api-inspector core-shutdown-diagnostics [--process-file <path>] [--service-file <path>] [--log-file <path>] [--json] [--output <path>]`

Evaluates Stellar Core shutdown and restart readiness from supplied evidence. At least one input source is required: process exit information (`--process-file`), service-manager status (`--service-file`), or recent log lines (`--log-file`). All three may be combined.

`--process-file` accepts a JSON object with fields `processRunning` (boolean), `exitCode` (number), `terminationSignal` (string), and `pid` (number). `--service-file` accepts a JSON object with fields `manager` (string), `active` (boolean), `restartCount` (number), `enabledForAutostart` (boolean), and `rawStatus` (string). `--log-file` accepts a plain-text file of recent log lines, which are scanned for recognised shutdown and startup patterns.

The report produces a readiness check table, relevant log events, and a summary status of `healthy`, `warning`, `abnormal`, or `inconclusive`. Unavailable checks are reported as `n/a` rather than assumed to pass.

**This command is read-only.** It never stops, restarts, signals, or modifies a running Stellar Core process.

**Limitations:** A process that is no longer running does not prove a graceful shutdown. Log parsing is keyword-based and limited to the supplied window. Service manager availability varies by deployment.
