# Local integration testing

Validate Stellar API Inspector against a Stellar network running on your own machine. Results are marked `"target": "local-network"` so they cannot be mistaken for diagnostics of a public network.

## Quick start

Requirements: Node.js 20 or later, Docker, about 2.5 GB of disk space, and free ports 8000 and 11626.

```bash
npm install
npm run local-net -- test --managed
```

This starts a disposable network, runs every scenario and removes the network, also when a scenario fails or you press Ctrl+C. The first run downloads the image (about 500 MB).

To keep a network running between test runs:

```bash
npm run local-net -- up      # start and wait until ready
npm run local-net -- check   # are the services available?
npm run local-net -- test    # run the scenarios
npm run local-net -- down    # remove it again
```

The same commands are registered in the main CLI as `stellar-api-inspector local-net ...`.

## Services

| Service | Default endpoint | Needed by |
| --- | --- | --- |
| Horizon | `http://127.0.0.1:8000` | all scenarios except `soroban-contract` |
| Friendbot | `http://127.0.0.1:8000/friendbot` | `account-inspection`, `transaction-submission`, `soroban-contract` |
| Soroban RPC | `http://127.0.0.1:8000/rpc` | `soroban-contract` |
| Stellar Core | `http://127.0.0.1:11626` | `core-consistency` |

## Scenarios

| Id | Verifies |
| --- | --- |
| `ledger-retrieval` | Consecutive ledgers form a hash chain; a future ledger is reported as missing |
| `core-consistency` | Horizon serves the ledger hash that Stellar Core closed |
| `account-inspection` | Balances, trustline, data entry and signers of a fixture account match exactly |
| `transaction-submission` | A payment succeeds with the configured passphrase, one signed for another network is rejected, and only one fee is charged |
| `soroban-contract` | A Stellar Asset Contract can be deployed, invoked, simulated and inspected |

Run a subset with `--scenario ledger-retrieval core-consistency`.

## Configuration

Copy [`config/local-net.example.json`](../config/local-net.example.json), which contains the defaults, and pass it with `--config <path>`. Every setting is optional.

| Setting | Environment override |
| --- | --- |
| `networkPassphrase` | `LOCAL_STELLAR_NETWORK_PASSPHRASE` |
| `endpoints.horizon` | `LOCAL_STELLAR_HORIZON_URL` |
| `endpoints.rpc` | `LOCAL_STELLAR_RPC_URL` |
| `endpoints.friendbot` | `LOCAL_STELLAR_FRIENDBOT_URL` |
| `endpoints.core` | `LOCAL_STELLAR_CORE_URL` |
| `container.image` | `LOCAL_STELLAR_IMAGE` |
| `timeouts.requestMs`, `timeouts.scenarioMs`, `timeouts.startupMs` | none |

Set an endpoint to `null` to disable that service. For managed networks (`up`, `test --managed`) Horizon, RPC and Friendbot must share one port and use the paths shown above; change the port to avoid conflicts.

`HORIZON_URL`, `SOROBAN_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE` and `STELLAR_SECRET_KEY` are ignored, because they may refer to public networks or real accounts.

To use services you started yourself, configure their endpoints and omit `--managed`:

```bash
docker run --rm -p 127.0.0.1:8000:8000 -p 127.0.0.1:11626:11626 \
  stellar/quickstart:v697-b1725.1-latest --local
```

## Results and exit codes

`--json` prints `{ "ok": true, "data": <report> }`. `ok` only means that a report was produced; read `data.outcome` or the exit code for the result. If no report could be produced, `ok` is `false` and `error` and `guidance` explain why.

| Exit code | `outcome` | Meaning |
| --- | --- | --- |
| 0 | `passed` | Every selected scenario passed |
| 1 | `failed` | A scenario failed, another host was contacted, cleanup failed, or an unexpected error occurred |
| 2 | `wrong-network` | Invalid configuration, or an endpoint serves a different network; nothing was run |
| 3 | `missing-dependencies` | A required service or Docker is unavailable |
| 4 | `incomplete` | The run was interrupted |

Each entry in `scenarios` is `passed`, `failed` (with the `service`, `step` and `message`), `blocked` (with the missing services in `blockedBy`) or `incomplete`.

## Safety

- **Endpoints** must be loopback addresses, and public network passphrases are rejected.
- **Identity:** before anything runs, Horizon, RPC and Core must report the configured passphrase. This catches a local port that forwards to a public network.
- **Connections:** during a test run, the process can only open sockets to the configured endpoints. Other attempts are refused, listed in `blockedConnections`, and fail the run.
- **Accounts** are derived from a random seed for each run; your own keys are never read. The seed is part of the report, so anyone can recreate these keys. Never fund them on a public network.

## Cleanup

`down` removes only containers carrying this tool's label, together with their anonymous volumes. Use `down --instance <name>` for one network and `down --all` for every network this tool started, for example after a crash or `kill -9`. The downloaded image is kept; remove it with `docker rmi`. No temporary files are created.

## Supported versions

| Component | Version |
| --- | --- |
| Image | `stellar/quickstart:v697-b1725.1-latest` |
| Stellar Core | 30.0.0 (Protocol 30) |
| Stellar RPC | 30.0.1 |

The tag is immutable, so all runs use the same versions. Other images can be configured but are untested. To upgrade, change `DEFAULT_IMAGE` in `src/services/local-net/config.ts`, the example configuration and this table.

## Known limitations

- Services must be reachable through loopback. For services in another container or VM, publish or forward their ports.
- Accounts created on a network you manage yourself remain until you reset that network, and a `--seed` can be used only once per network.
- The bundled Stellar SDK 13 cannot decode transaction metadata from Protocol 23 or later. The scenarios read transaction status without decoding the metadata.
- Contract coverage uses the built-in asset contract; no custom WASM is deployed.
