---
id: 10748
title: "Octane's NavierStokes: versions for constant arguments, indexes in integers"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: numbers
goal: performance
sprint: current
related: [9479, 9412, 9925, 9569]
assignee: "ttraenkler/claude-octane"
---

# Octane's NavierStokes: versions for constant arguments, indexes in integers

## Problem

NavierStokes took 3.80 ms per run, V8 2.63 ms (2026-12-31, main 127e9df588, both measured the same way). Rewriting the
module by hand showed what V8 does and we do not:

| | ms |
| --- | --- |
| before | 3.85 |
| `lin_solve` for `a = 1`, which needs no product in its inner loop | 3.24 |
| and `row * rowSize` in integers | 2.95 |
| and `x \| 0` of a fraction with one truncation | 2.88 |

## Implementation Plan

- **Constant arguments.** `src/ir/passes/constant-arguments.ts` (new) makes one version of a function for the constant
  numbers of a call, where a loop has less to do then. It asks that by folding a copy, not by guessing. It reuses the
  versions of `function-versions.ts`, `calls` (moved to `parameter-guesses.ts`) and the hygiene passes. `constant-fold.ts`
  takes `x * 1` and `x / 1` for `x`.
- **Integer indexes.** The copy of a loop for its usual turns (#9479) also asks in front whether the numbers that an
  index is a multiple of are int32s. The conversion of an index back to its number is a part of its test, so
  `index-conversions.ts` accepts it, and what holds behind a jump (`holdsBehind`) is one rule for both users of
  `index-uses.ts`.
- **`x | 0`.** `emitWasmInt32Coercion` truncates to an i64 once instead of asking for the exponent twice.
- Quality: one way to make versions, one rule for what holds behind a branch, no special case for Octane.
- Acceptance: NavierStokes below 3.3 ms, no other Octane program slower, answers as in the engine for row lengths that
  are fractions, NaN, -0 or past int32.

## Result

CPU time per run at the least over 4 to 9 processes in turns, against main 599077588c (2026-12-31):

| ms | main | here | V8 |
| --- | --- | --- | --- |
| NavierStokes | 3.80 | 3.08 | 2.63 |
| Crypto | 3.27 | 3.19 | 2.28 |
| Richards | 0.078 | 0.079 | |
| DeltaBlue | 0.180 | 0.183 | |
| RayTrace | 0.48 to 0.54 | 0.50 | |
| Splay | 0.92 | 0.93 | |
| Box2D | 5.95 | 5.94 | |

Only NavierStokes gets a version. In the others the conversion to an int32 changed, and nothing outside the noise did.

What a fresh review found, with its programs in the tests now:

- `shareDirectEnvironments` gave a local function a new environment, but not its version, which trapped. `ClosureUses`
  leaves an environment alone that a version reads as well.
- The answer of a branch with a steady test is not steady itself. `steadyStepsOf` says which results change.

`tests/issue-9656-indexes-in-bounds.test.ts` failed on main already: since #10720 its list `[1, 2, 3, 4]` is kept as
int32s, which that proof does not cover. The list has a fraction now, so that the test shows what it is for.

Left: 0.2 ms by hand in the loops that copy borders and in the general copy of each loop.
