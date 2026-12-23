# Plugin Guide

Plugins add custom, read-only diagnostic commands to `stellar-api-inspector`
without modifying the core app. They reuse the app's Horizon/Soroban clients,
logging, configuration, cancellation and output formatting.

> **Trust model.** A plugin is ordinary Node.js code that runs in the CLI
> process. Installing one means *you trust it*. The host provides **error
> isolation** (load/init/run failures, timeouts and malformed results are
> contained and reported) but not a security sandbox. Only install plugins you
> have reviewed.

## Explicit loading only

Plugins are loaded **only** if you registered them with `plugin install`. The
CLI never scans directories, `node_modules`, or the current working directory
for plugins, and installing a plugin only reads its manifest — the plugin code
is not executed until a later run loads it.

The registry lives at `~/.stellar-api-inspector/plugins.json`
(override with `STELLAR_INSPECTOR_PLUGIN_REGISTRY`).

## Managing plugins

```bash
stellar-api-inspector plugin install ./my-plugin/stellar-plugin.json
stellar-api-inspector plugin list              # installed (with load status) + bundled examples
stellar-api-inspector plugin list --json
stellar-api-inspector plugin remove my-plugin  # unregisters; files are not deleted
```

`install` rejects invalid manifests, incompatible versions, missing entry
points, duplicate ids, and commands that collide with core commands or other
plugins. At startup a plugin that fails to load is skipped with a warning
(`[WARN] Plugin x was not loaded (stage): reason`); all core commands keep
working.

## Manifest (`stellar-plugin.json`)

```json
{
  "id": "ledger-lag",
  "name": "Ledger Lag Check",
  "version": "1.0.0",
  "description": "Read-only check that Horizon's latest ledger is recent.",
  "entry": "index.js",
  "commands": ["ledger-lag"],
  "compatibility": { "pluginApi": 1, "inspector": ">=1.0.0 <2.0.0" }
}
```

| Field | Rules |
| --- | --- |
| `id` | Unique; lowercase letters, digits, dashes (max 64). |
| `name`, `description` | Non-empty strings. |
| `version` | `x.y.z`. |
| `entry` | CommonJS `.js`/`.cjs` file, relative, must stay inside the manifest directory. |
| `commands` | Every command name the plugin registers (declared up front so conflicts are detected before any code runs). Must exactly match the commands the module registers. |
| `compatibility.pluginApi` | Major version of the Plugin API you built against. |
| `compatibility.inspector` | Supported app versions: `>=1.0.0 <2.0.0`, `^1.2.0`, `~1.2.0`, `1.x`, `*`. |

## Plugin module

```js
module.exports = {
  commands: [{
    name: 'ledger-lag',
    description: 'Check that the latest Horizon ledger closed recently',
    arguments: [],                       // [{ name, description, required }]
    options: [{ flags: '-m, --max-age <seconds>', description: '...', defaultValue: '30' }],
    async run(ctx) {
      const page = await ctx.services.horizon().ledgers().order('desc').limit(1).call();
      return { status: 'pass', summary: '...', findings: [], data: {} };
    },
  }],
  async init(ctx) {},     // optional; throwing/rejecting prevents the plugin from loading (10s limit)
  async dispose() {},     // optional; called once at exit, errors ignored
};
```

`module.exports`, `exports.default` or `exports.plugin` are all accepted.
See [`examples/plugins/ledger-lag`](../examples/plugins/ledger-lag).

### Context (`ctx`)

| Member | Description |
| --- | --- |
| `ctx.plugin` | `{ id, version }` |
| `ctx.args`, `ctx.options` | Parsed arguments / options (frozen). |
| `ctx.config` | Frozen `{ horizonUrl, rpcUrl, json }` (from `--horizon-url`, `--rpc-url`, `HORIZON_URL`, `SOROBAN_RPC_URL`, `--json`). |
| `ctx.services.horizon()` | Shared `Horizon.Server`. |
| `ctx.services.sorobanRpc()` | Shared `rpc.Server`. |
| `ctx.logger` | `debug/info/warn/error`, prefixed with the plugin id; honours `--json` (stderr). |
| `ctx.signal` | `AbortSignal` fired on Ctrl+C or timeout — pass it to long-running work. |

Every plugin command also gets `--json`, `--horizon-url` and `--rpc-url`
automatically. Plugins should not create their own Horizon or Soroban RPC
clients; use `ctx.services`.

### Result

`run` must return:

```ts
{ status: 'pass' | 'warn' | 'fail', summary: string,
  findings?: { level: 'info' | 'warn' | 'error', message: string, details?: object }[],
  data?: unknown }
```

* `fail` is a legitimate diagnostic outcome → exit code 1.
* Throwing, rejecting, timing out (30s), cancellation or returning a malformed
  result is a **plugin error**: reported as `Plugin "id" command "x" failed: …`
  (or `{ ok: false, error, code }` with `--json`), exit code 1 — never shown as
  a passing result.

With `--json` success output is `{ ok: true, data: { plugin, command, result } }`.

## Versioning & compatibility

`PLUGIN_API_VERSION` (currently `1.0.0`) follows semver:

* **Major** — breaking change to the interface; plugins declaring another
  `pluginApi` major are rejected with an explanation.
* **Minor** — additive (new optional fields/services); existing plugins work.
* **Patch** — fixes only.

Plugins are also checked against the app version via `compatibility.inspector`.

## Limitations

* Same-process execution: a plugin can still crash the process via
  uncaught exceptions in detached async work, or block the event loop.
* Plugins are CommonJS JavaScript; compile TypeScript plugins first.
* No marketplace or package registry — install from a local manifest path.
