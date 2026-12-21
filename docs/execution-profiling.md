# Execution Profiling

Profiling shows how long a command took. It is off by default.

- `--profile`: show the timing profile
- `--profile-output <file>`: also save it as JSON; this enables profiling by itself

Put these options after the command name:

```bash
stellar-api-inspector ledger 50000000 --profile
stellar-api-inspector ledger 50000000 --json --profile-output timing.json
```

A few commands already have a `--profile <name>` option with another meaning. Use `--profile-output` with those.

## Where the profile appears

- **Text output:** a summary on stderr. The report on stdout is unchanged.
- **`--json`:** a `profile` field added to the JSON object on stdout. If stdout has no JSON object, for example because the report was saved with `--output`, the profile is printed on stderr as JSON.

Commands that fail after they start are profiled too. Invalid arguments are rejected before profiling begins. Profiling does not change the exit code.

## Fields

All durations are in milliseconds.

| Field | Meaning |
|---|---|
| `schemaVersion` | Version of this structure, currently 1 |
| `command` | Command name, without arguments |
| `exitCode` | Exit code of the command |
| `totalMs` | From process start to exit |
| `startupMs` | Loading the CLI and parsing arguments |
| `commandMs` | Running the command |
| `externalMs` | Part of `commandMs` with at least one external request in progress |
| `localMs` | `commandMs` minus `externalMs` |
| `stages` | `name`, `count` and `durationMs` for each measured stage |
| `externalRequests` | `host`, `method`, `status`, `outcome` and `durationMs` for each request |

Stages:

- `xdr-decoding`: decoding XDR with the Stellar SDK
- `report-generation`: rendering tables and converting reports to JSON with the shared helpers

## Privacy

Arguments, URLs, headers, and request and response contents are never recorded. Only the host name of each request is.

## Limitations

- Requests that overlap count once in `externalMs`, so their durations can add up to more.
- `localMs` does not include work done while a request was in progress.
- Requests are observed for `fetch` and Node's HTTP client. Direct socket connections, such as TLS inspection, count as local time.
- Formatting done inside individual commands is not part of `report-generation`.
- A single run is affected by caching and system load. Compare several runs.
