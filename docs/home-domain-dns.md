# Home Domain DNS Resolution Inspector (ISSUE-333)

`home-domain-dns` resolves the DNS records of a Stellar account home domain and reports resolution failures, malformed inputs and CNAME chain problems that can prevent clients from discovering the domain's infrastructure.

## Usage

```bash
# Supplied domain
npm run dev -- home-domain-dns example.com

# Domain taken from an account's home_domain (fetched through Horizon)
npm run dev -- home-domain-dns --account GABC...XYZ --horizon https://horizon.stellar.org

# Custom resolvers, per-query timeout, JSON output saved to a file
npm run dev -- home-domain-dns example.com -r 1.1.1.1 -r 8.8.8.8 --timeout 3000 --json -o result.json
```

Provide either a `[domain]` argument or `--account <id>`, not both.

| Option | Description |
| --- | --- |
| `-a, --account <id>` | Read `home_domain` from this account via Horizon |
| `--horizon <url>` | Horizon endpoint used with `--account` |
| `-r, --resolver <ip>` | Resolver IP address; repeatable. System resolvers are used when omitted |
| `--timeout <ms>` | Timeout per DNS query (default `5000`, max `60000`) |
| `-j, --json` | JSON envelope output (`{ "ok": true, "data": { ... } }`) |
| `-o, --output <path>` | Write output to a file |

## Input normalization

- Input is trimmed, lowercased and a trailing dot is removed.
- Scheme, path, port, credentials and whitespace are rejected: the value must be a bare hostname.
- IP address literals, single-label names and invalid labels are rejected. Internationalized names must be given in punycode.
- Domains longer than 32 bytes produce a `HOME_DOMAIN_TOO_LONG` warning, since Stellar `home_domain` values are limited to 32 bytes on-chain.
- Malformed input is reported as `INVALID_HOSTNAME` and no DNS query is sent.

## Resolver behavior

- A and AAAA queries run concurrently with the CNAME chain walk.
- Each query is bounded by `--timeout` (enforced by the inspector as a hard deadline, and by the resolver with a single attempt), so the command never blocks indefinitely.
- CNAME chains are followed hop by hop, up to 8 hops. Loops and over-long chains are reported; no records are inferred.
- Resolved addresses are reported as returned by the resolver. The `records`, `lookups` and `cnameChain` fields reflect only observed answers.

## Findings

| Code | Severity | Meaning |
| --- | --- | --- |
| `INVALID_HOSTNAME` | error | Input is not a valid bare hostname |
| `HOME_DOMAIN_TOO_LONG` | warning | Domain exceeds the 32-byte home_domain limit |
| `DOMAIN_NOT_FOUND` | error | A or AAAA lookup returned NXDOMAIN |
| `RESOLVER_FAILURE` | error | A or AAAA lookup failed (e.g. SERVFAIL, REFUSED) |
| `LOOKUP_TIMEOUT` | inconclusive | A or AAAA lookup exceeded the timeout |
| `NO_A_RECORDS` | warning | No A records returned |
| `NO_AAAA_RECORDS` | info | No AAAA records returned |
| `NO_ADDRESS_RECORDS` | error | Neither A nor AAAA records returned |
| `MULTIPLE_ADDRESSES` | info | More than one address record resolved |
| `CNAME_LOOP` | error | CNAME chain loops |
| `CNAME_CHAIN_TOO_LONG` | error | CNAME chain exceeds 8 hops |
| `CNAME_TARGET_NXDOMAIN` | error | A CNAME target does not exist |
| `CNAME_CHAIN_INCOMPLETE` | error | CNAME chain ends without address records |
| `CNAME_LOOKUP_TIMEOUT` / `CNAME_LOOKUP_FAILED` | inconclusive / error | A CNAME lookup timed out or failed |
| `NO_HOME_DOMAIN` | inconclusive | `--account` has no `home_domain`; no DNS queries are sent |

Status is `failed` if any error finding exists, `inconclusive` if any inconclusive finding exists without errors, and `ok` otherwise.

## JSON output

`data` contains: `source` (domain or account, including the Horizon URL and fetched `homeDomain`), `domain`, `resolver` (`source`: `system` or `custom`, `servers`, `timeoutMs`), `lookups` (per type: outcome, count, code), `records` (`A`, `AAAA`), `recordTypesReturned`, `cnameChain`, `chainTerminal`, `findings`, `summary`, `status`, `limitation` and `inspectedAt`.

## Limitations

- Results are DNS observations only. Successful resolution does **not** prove domain ownership, that `stellar.toml` is published or valid, or that federation or SEP services behave correctly. Use the existing home-domain and TOML inspectors for those checks.
- Only A, AAAA and CNAME records are inspected.
- Resolver selection uses the Node.js `dns` module. DNS-over-HTTPS/TLS and DNSSEC validation are not supported.
- Answers can vary by resolver and cache state; a single run is a point-in-time observation.
