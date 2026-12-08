---
id: 7905
title: "Octane harness: an IR-only lane through the Prepared whole-program front door"
status: done
created: 2026-12-07
updated: 2026-12-07
completed: 2026-12-07
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: benchmarks, ir
goal: ir-full-coverage
sprint: current
horizon: s
assignee: ttraenkler/claude-octane
related: [874, 7354]
---

# #7905 — Octane harness: an IR-only lane

## Problem

The Octane harness (#874) has no lane that measures the IR-only path. Passing
`wholeProgram: { kind: "prepared-program-required", version: 1 }` to `compile()`
from `src/index.ts` does nothing: that entry ignores the option and compiles with
the legacy front end, so a "standalone + wholeProgram" lane silently reports
legacy numbers (observed on main `bf541eb6`, 2026-12-07: richards/deltablue/crypto
"passed" on such a lane while the real Prepared compile aborts at module init).

## Implementation Plan

- `benchmarks/octane/worker-js2.mjs`: add lane `ir` = `target: "standalone"` plus
  the `wholeProgram` request, compiled through `compile` from
  `src/test262/test262-prepared-entry.ts` (the same front door as
  `TEST262_COMPILER_PATH=ir`). It does not pass `runtimeEvalProvider: false`: a
  strict Prepared compile refuses to disable a demanded eval provider. Linking
  and instantiation reuse the standalone branch.
- Each `ir` row records `irEmitted` (`requiredPreparedEmission(result)` is
  defined), `irUnits`, `irAbortBodies` and the first 12 abort rows with their
  refusal code/detail, plus `irFailure` for a refused compile.
- `benchmarks/octane/run.mjs`: register `ir` in `ALL_LANES` / `JS2_LANES`.
- README: lane table row and the warning about the legacy entry.

Acceptance: `pnpm run benchmark:octane -- --only richards --lanes ir` prints a
row with `irEmitted: true` and the abort list; no `src/` change.

## Result (run 2026-12-07, main `bf541eb6`, 4-vCPU cloud box)

`pnpm run benchmark:octane -- --lanes node,standalone,ir --timeout 600`.

| bench | node score | legacy standalone (score, share of V8) | ir |
| --- | --- | --- | --- |
| richards | 36507 | 954 (2.6 %) | runtime-error at init, 6 abort bodies |
| deltablue | 91014 | 658 (0.7 %) | runtime-error at init, 6 |
| crypto | 19331 | 67 (0.3 %) | runtime-error at init, 9 |
| raytrace | 70650 | 270 (0.4 %) | compile-error: `Object.extend` has no Prepared intrinsic |
| navier-stokes | 43261 | 585 (1.4 %) | compile-error: direct call of `checkResult` installs no receiver for `this` |
| splay | 9804 | 1364 (14 %) | runtime-error at init, 6 |
| regexp | 8074 | 216 (2.7 %) | runtime-error at init, 7 |
| earley-boyer | 26270 | 169 (0.6 %) | compile-error: octal escape sequences not allowed |
| box2d | 127853 (unvalidated) | runtime-error | runtime-error at init, 49 |
| zlib | 90581 (unvalidated) | quickjs provider not built locally | compile-error: `eval` not in scope |
| code-load | 18603 | quickjs provider not built locally | runtime-error at init, 8 |
| typescript | 86428 | instantiate-error: host import `env.__timer_set_timeout` | compile-error: ToPrimitive with `Symbol` |
| mandreel | 55531 (unvalidated) | skipped (timeout) | compile-error: direct call installs no receiver for `this` |

Seven benches stop in Octane's shared `base.js` before any benchmark code runs.
The abort bodies there, identical across benches (driver line numbers):

- L32 `performance.now = (function(){ return … || Date.now; })()` — `Date.now`
  as a value has no Prepared intrinsic (this is the trap that fires first);
- L50 `function Benchmark(…)` — "conditional arm has no carrier";
- L141 `BenchmarkSuite.RunSuites` — closure captures the reassigned parameter
  `skipBenchmarks`;
- L191/201/211 `GeometricMean*` — `log += Math.log(numbers[i])`: compound
  assign RHS has no numeric carrier.

Follow-up for those four gaps is its own issue.
