# Exit Codes

| Code | Name | Meaning |
|---|---|---|
| 0 | `SUCCESS` | The command completed. Any findings were below the `--fail-on` level. |
| 1 | `FINDINGS` | The command completed and wrote its report, and the report contains findings. |
| 2 | `INVALID_INPUT` | Arguments, files or other input were missing, malformed or not found. |
| 3 | `SERVICE_UNAVAILABLE` | Horizon, Soroban RPC, Stellar Core or another service could not be reached, timed out, limited the request rate, or returned a server error. |
| 70 | `INTERNAL_ERROR` | Unexpected error, or a feature that is not available in this build. |

The codes are defined in `src/cli/exit-codes.ts`.

Code 1 means the inspection worked but the inspected resource did not pass. Codes 2, 3 and 70 mean the inspection could not be completed.

## Choosing what fails

`--fail-on <level>` sets which findings return code 1:

- `warning` (default): any finding that the command treats as a failure
- `error`: only errors
- `never`: no findings; codes 2, 3 and 70 are still returned

The report is the same for every level. Commands that do not grade their findings report them as errors.

## JSON output

With `--json`, most failures print `{"ok": false, "error": "...", "code": <exit code>}` on stdout. Reports are written before code 1 is returned.

## Automation example

```bash
stellar-api-inspector tx-memo-encoding "$XDR" --json > report.json
case $? in
  0) echo "passed" ;;
  1) echo "findings, see report.json" ;;
  3) echo "service unavailable, retry later" ;;
  *) echo "could not run" ; exit 1 ;;
esac
```

## Changes from earlier versions

- Failures that returned 1 now return 2, 3 or 70. Scripts that check for "not 0" are not affected.
- `horizon-pagination-audit`, `tx-envelope-size` and `tx-memo-encoding` returned 2 for findings and now return 1.

## Notes

- Errors are classified from error codes, HTTP status codes and, for wrapped errors, the message. An unusual service error can be reported as code 2.
- Credentials in URLs, secret seeds, tokens and passwords are removed from messages on stderr and from JSON errors.

## For contributors

- Call `reportFindings('error' | 'warning')` after writing a report that contains findings.
- In a `catch` block, use `exitCodeForError(err)`.
- For invalid input, use `ExitCode.INVALID_INPUT`.
