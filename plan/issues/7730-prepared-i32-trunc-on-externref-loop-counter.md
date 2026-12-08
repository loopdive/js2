---
id: 7730
title: "Prepared path: `a[i | 0]` after a for-loop throws an i32.trunc_sat_f64_s invariant (externref operand)"
status: ready
created: 2026-12-03
updated: 2026-12-03
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
related: [7684, 7717]
---

# `a[i | 0]` after a loop: `i32.trunc_sat_f64_s operand must be f64, got externref`

## Problem (measured)

Found while reviewing #7717, unrelated to it. Measured on main `bd05368b`
(2026-12-03) through the Prepared entry (`src/test262/test262-prepared-entry.ts`
`compile`, standalone, the runner's script options), it fails on main
without #7717:

```js
function f() { var a = [1, 2, 3]; for (var i = 0; i < 2; i++) {} return a[i | 0]; }
if (f() !== 3) throw new Error("bad");
```

The compile throws:

```
PreparedIrProgramInvariantError ir-unit:v1:…:root:top-level-function:…:
i32.trunc_sat_f64_s operand must be f64, got externref (value 26)
```

| Variant (inside a function) | Result |
| --- | --- |
| `for (var i = 0; i < 2; i++) {}` then `a[i \| 0]` | invariant error (above) |
| same, the loop body is `s += 'x'`, then `s + a[i \| 0]` | same invariant error |
| `var i = 2; return a[i \| 0];` (no loop) | runs |
| the loop and `a[i \| 0]` at top level (script scope) | runs |

So a function-local `var` that a loop updates reaches `i | 0` with its
carrier (externref) while the lowering of `| 0` emits
`i32.trunc_sat_f64_s` on it as if it were an f64. The selector should either
unbox the value through ToNumber first or refuse; an invariant error is
neither.

## Implementation Plan

To be written by whoever takes it: find where `x | 0` (ToInt32) is lowered
for a slot whose type after the loop's widening is the dynamic carrier, and
make it take the dynamic ToNumber → ToInt32 path (or refuse at select).
Acceptance: the repro agrees with node; a test next to the existing ToInt32
tests; no change in ordinary/gc bytes.
