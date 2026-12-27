---
id: 9749
title: "Format invariant numeric string operands once per loop on both Prepared backends"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: string
goal: performance
---

# Format invariant numeric string operands once per loop on both Prepared backends

The dynamic clsx workload builds strings from numbers and literals. The
first dump appeared to show three binary joins on the hot path.

## Implementation Plan

Inspect the arguments reaching the existing batchStringConcat pass in
src/ir/passes/batch-string-concat.ts. Reuse its arity limits, ownership
tests, allocation tracking and native helper. Keep side effects and
observable conversions in source order. Respect multiple uses and
different control paths. Avoid a new target-specific optimization.
Measure dynamic npm drivers with V8 and direct Wasm controls and check
the generated string contents on both targets.

## Trace and revised plan

The four inputs are already batched. The three binary joins in the dump
are the long-text fallback. Before the join, the driver converts both a
loop-invariant number and an induction variable on every iteration.
In src/ir/passes/hoist-invariants.ts reuse the existing value, slot and
loop-parameter checks for the native number formatter. Carry standalone
mode from src/ir/prepared-program/function-passes.ts. The host can import
the formatter, so preserve the full call barrier there. Leave the existing
concat pass and its fallback untouched.

Use the existing first-iteration guard. A typed null on its unused arm
needs no allocation site. Route string nulls through the existing
resolveString contract in src/ir/lower-generic.ts. Check replay
with both folded and dynamic guards in tests/issue-9188-function-store.test.ts.
Check the placement and observable answers with
tests/issue-9120-hoist-loop-invariants.test.ts, including zero trips,
changing slots, conditional calls, nested loops and a host import.

## Result

On 21ceba4b19c1e, 2026-12-26, the shared loop pass moves the native
formatter of the seed behind the existing entry guard. The index stays
in the loop. The empty branch uses the common string carrier and adds
no allocation to the function store. An earlier empty-string version
lost allocation metadata on replay when a constant guard folded away.

The dynamic clsx 2.1.1 driver builds 100,000 inputs per batch at seed
3748 and checks the accumulated lengths. Node 25.9.0 arm64, O4, two
opposite orders of 32 measured groups each, 10 warmups per order.
Median warm ns per operation, including the input construction.

| Backend | Main | Changed | V8 | Direct WasmGC | Median paired change | Added bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 89.25 | 83.88 | 27.32 | 318.79 | -3.82% | 44 |
| Linear | 91.56 | 83.62 | 29.91 | 339.07 | -7.00% | 11 |

41/64 and 48/64 pairs improved respectively. The cookie 2.0.1
control produced byte-identical modules on each target. Six local
suites passed 167 tests. Standalone IR passed 200 selected Test262
cases for number formatting, addition, for and while loops.
