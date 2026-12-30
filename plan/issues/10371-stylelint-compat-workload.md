---
id: 10371
title: Show the public Stylelint lint results in npm compatibility reports
status: done
sprint: current
created: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: test
area: benchmarks
goal: npm-library-support
depends_on: [10273]
related: [10247, 10271, 10344]
assignee: "ttraenkler/codex"
---

## Reproduction

The Stylelint 17.14.1 row in `benchmarks/results/npm-compat.json` on
`91b804a779cd9a`, measured 2026-12-28 at 03:32 UTC, reports 108/108 selected
upstream tests and has no `tests.packageApiWorkload`. The timing operation
checks `typeof stylelint.lint` and the input length. Neither result describes
the public asynchronous call that checks CSS.

## Implementation Plan

- In `tests/dogfood/stylelint-lint.mjs`, share the pinned drivers, standalone
  setup and asynchronous result reader between the timing CLI and a bounded
  report worker. Reuse `packageEntryCompileOptions`, `PACKAGE_ENTRY_LIMITS`
  and `UpstreamEmbedder`. Keep the CLI's 32 paired rounds per input.
- Have the worker compare two distinct inputs under the `no-empty-source`
  rule. Check the live Node answers against fixed expectations, then compare
  Wasm's error flag, warning count, rule, severity and location to Node. Keep
  differences and guest errors with their inputs. A missing oracle or
  incomplete run must give a reason and no score.
- In `scripts/generate-npm-compat-report.mjs`, replace the catalog workload
  selector with a registry in `tests/helpers/npm-catalog-workload.mjs`.
  Test the shared entry check directly, including its diagnostic when the
  runner cannot start. Attach the API result beside upstream test evidence
  without changing upstream counts, the timing operation or generated data.
- Review reproduced a false positive in `scripts/lib/npm-compat-correctness.mjs`.
  Adding a 1/2 API comparison to the 108/108 selected tests still yielded
  `verified`. Have `correctnessVerdict` reuse the same scoring function for
  each result. A measured API difference must affect the overall verdict
  and rollup. Preserve the suite's own counts and failures. Blocked and
  missing comparisons contribute no score.
- Exercise successful and divergent calls, failures before and during the
  worker, and the report field consumed by the chart. Check that the CLI and
  catalog share one implementation of the lint call and that importing the
  harness starts no compile. Run scoped tests, formatting and lint checks.
  Verify the full worker with the standalone console assertions available.

## Verification

On 2026-12-28, the full standalone Stylelint 17.14.1 worker matched Node
25.9.0 on both inputs. Empty CSS gave one `no-empty-source` error at line 1,
column 1. `a { color: red; }` gave no warnings. The isolated run used
`91b804a779cd9a` with this workload change and the console assertion changes
from the first-parent diff of `1eb327ea741f40`. It took 299.278 seconds
including setup and compilation. This checks one lint rule.

The report merger preserved both cases. In a focused JSDOM check, the
chart at `91b804a779cd9a` and the pending chart at `9a0ace7b0ff611` both
displayed `API check` with `2/2 matched Node`. No new upstream suite or
speed measurement was made. The normal report refresh publishes the row.

The bounded worker can be run on its own with Node and the installed packages.

```sh
export TZ=UTC GOMAXPROCS=2 BINARYEN_CORES=1 VITEST_MAX_FORKS=1
export UV_THREADPOOL_SIZE=1 COMPILER_POOL_SIZE=1 NODE_OPTIONS=--v8-pool-size=1
node --import tsx --input-type=module -e '
  import { runHarness } from "./tests/dogfood/stylelint-lint.mjs";
  const { tests } = await runHarness();
  console.log(JSON.stringify(tests, null, 2));
  if (tests.status !== "measured" || tests.passed !== 2 || tests.total !== 2) process.exitCode = 1;
'
```

For a complete refresh of this package, including the independent upstream
suite and both timing workers, use
`node --import tsx scripts/generate-npm-compat-report.mjs --only stylelint --no-write --partial-output .tmp/stylelint.json`.
This longer command was not run for the focused check.

On 2026-12-28, 76/76 focused tests passed across the Stylelint workload,
Stylelint default export, npm worker limits, API comparisons, verdicts and chart.
These include direct tests that a failed entry or invalid binary preserves
its diagnostic without starting the API worker.
Prettier, Node syntax checks, Biome on the TypeScript test and
`git diff --check` passed.

The two regression tests failed on the original verdict. A wrong warning
column and a guest trap each gave a 1/2 API result but the package still
showed `verified`. Both now give `divergent` in the verdict and the rollup.
The suite keeps its 108/108 result. A blocked or missing comparison leaves
the suite verdict alone, and a passing comparison cannot hide a suite
failure. Recomputing all 78 stored package verdicts preserved the old
results. The same check passed in a temporary combination with the
pending verdict changes at `9a0ace7b0ff611`, including their throw diagnostic.

Five local controls used the generator and partial report merger with
substituted worker results. Both a complete match and a single mismatch
reached `tests.packageApiWorkload`. Failed entry compilation and invalid
Wasm each prevented a second compile and retained the entry diagnostic.
A failed worker received no score. The upstream counts and the two
independent timing results remained unchanged throughout.

Small Wasm fixtures with the real Node driver exercised a rejection, a
wrong warning column, a trap followed by a fresh instance, an unsettled
promise and a failed compile. The timing CLI retained 64 paired calls and
24 warm pairs per input on the matching fixture. Those checks exercise the
reporting logic and provide no package timing measurement.
