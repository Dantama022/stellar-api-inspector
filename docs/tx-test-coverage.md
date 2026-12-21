# Transaction Workflow Test Coverage Analyzer (ISSUE-404)

`tx-test-coverage` reports which supported transaction capabilities have
automated tests, broken down into **positive**, **negative** and **boundary**
scenarios. It measures coverage of features, not lines or statements.

The analyzer only reads files: it does not run tests, execute transactions or
use a network, and its output is deterministic for the same inventory and tests.

## Usage

```bash
stellar-api-inspector tx-test-coverage                       # terminal report
stellar-api-inspector tx-test-coverage --json                # structured output
stellar-api-inspector tx-test-coverage --category operation  # envelope | operation | validation
stellar-api-inspector tx-test-coverage --operation payment
stellar-api-inspector tx-test-coverage --scenario boundary   # positive | negative | boundary

# CI gates (exit code 1 when not met)
stellar-api-inspector tx-test-coverage --min-coverage 60 --fail-on-uncovered
```

Defaults: `--inventory tests/transaction-capabilities.json`, `--tests tests`.

## Capability inventory

`tests/transaction-capabilities.json` lists the transaction capabilities the
project supports:

```json
{
  "schemaVersion": "1.0.0",
  "capabilities": [
    {
      "id": "operation.payment",
      "category": "operation",
      "operationType": "payment",
      "description": "Payments of native and issued assets",
      "requiredScenarios": ["positive", "negative"]
    }
  ]
}
```

- `id`: lowercase dotted identifier, unique.
- `category`: `envelope`, `operation` or `validation`.
- `operationType`: required for `operation` capabilities (SDK operation type name).
- `requiredScenarios`: scenario types that must each have at least one test.
  Defaults to `["positive", "negative"]`.

An invalid inventory stops the analysis with one message per problem.

## Associating tests

Put an annotation comment directly above an `it(...)` or `test(...)` call. A test
can carry several annotations, and one annotation can name several scenario types:

```ts
// @tx-capability operation.payment positive
it('decodes a valid payment transaction envelope', () => { ... });

// @tx-capability validation.malformed-xdr negative
// @tx-capability envelope.v1 negative
it('returns clear errors for malformed XDR', () => { ... });
```

| Scenario   | Use for                                                        |
| ---------- | -------------------------------------------------------------- |
| `positive` | The capability works with valid input.                         |
| `negative` | Invalid input is rejected or diagnosed.                        |
| `boundary` | Limits and edge values (empty, maximum, equal-to-threshold).   |

Test files are `*.test.ts` / `*.spec.ts` (and `.js`) under the tests directory.

## Report

Each capability is `covered` (every required scenario has a test), `partial`, or
`uncovered`, with the missing scenarios and the test references (file, line, test
name) that support each claim.

Warnings are reported for:

| Code                          | Meaning                                                    |
| ----------------------------- | ---------------------------------------------------------- |
| `CAPABILITY_UNTESTED`         | No associated tests. A gap in evidence, not proof of a bug. |
| `CAPABILITY_PARTIALLY_TESTED` | Some required scenarios have no test.                      |
| `UNKNOWN_CAPABILITY`          | An annotation names an id that is not in the inventory.    |
| `UNKNOWN_SCENARIO_TYPE`       | An annotation uses a scenario type other than the three above. |
| `ANNOTATION_WITHOUT_TEST`     | An annotation is not directly above a test and was ignored. |
| `ANNOTATION_WITHOUT_SCENARIO` | An annotation names no scenario type.                      |

`coveragePercent` is the share of selected capabilities that are fully covered.
With `--scenario`, only capabilities that require that scenario are included, and
only that scenario counts.

## Maintaining the inventory

When transaction functionality changes:

1. Add a capability entry for each new envelope type, operation type or
   validation rule, with the scenarios it must be tested for.
2. Annotate the tests that exercise it. Until then it is reported as
   `CAPABILITY_UNTESTED`, so new features are visible as gaps in review and CI.
3. When a capability is removed, delete its entry and annotations; leftover
   annotations are reported as `UNKNOWN_CAPABILITY`.

## Limitations

- Coverage is only as accurate as the annotations: the analyzer trusts that an
  annotated test exercises the capability and does not inspect assertions.
- Annotations must sit directly above the test call (comments may be in between);
  tests generated dynamically in loops cannot be annotated individually.
