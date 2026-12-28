---
id: 10269
title: Keep npm API comparisons when the performance checksum traps
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
related: [10244]
---

## Measurement

The dynamic driver first checks the benchmark seed 4381. A trap there
used to suppress every API comparison, even when some of the three
advertised inputs could run successfully. Reusing an instance after a
trap could also expose later inputs to partially updated state.

## Implementation Plan

- Keep the original operation, compiled module, checksum error and phase.
  After a Wasm trap, use a fresh instance of that same module for each
  remaining API input. Replay module initialization and input setup.
- Retain the normal successful path. Compare each actual result with Node.
  Count an API call that throws as a failed case. Block the score if a
  reference or setup step fails. Never generate a speed from a failed lane.

## Verification

Run the npm popular package and API evidence tests with one Vitest worker.
The tests exercise a Wasm global mutated before a trap and check blocked
setup, missing reference results and successful comparisons.

On 2026-12-28, diagnostic runs of the report with Node 25.9.0,
`--only ms --perf-only --lane standalone-dynamic --no-write` and
`--reuse-standalone-binary` compared small Wasm fixtures with pinned
`ms` 2.1.3. The partial reports retained 2/3 and 3/3 comparisons while
the dynamic lane reported a checksum error in both runs. A module initialization
trap produced no API score. These fixtures exercise report handling only.
