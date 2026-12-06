---
id: 7895
title: "Math library slice 4: Math.atan, atan2, asin, acos from V8's own algorithms"
status: in-progress
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: stdlib, ir, compiler
goal: ir-full-coverage
sprint: current
horizon: m
es_edition: ES5
assignee: ttraenkler/claude
related: [7566, 7666, 7665, 7896, 7674]
---

# #7895 — `Math.atan`, `atan2`, `asin`, `acos` in the math library

## Problem

On the Prepared path (`TEST262_COMPILER_PATH=ir`), 18 ES5 test262 files fail to compile with
`physical setup cannot be materialized (1 gap): body <module-init> intrinsic math.<m> needs callable provider
materialization` (measured on main 3208f6d9, 2026-12-06, with the census toolchain's real harness assembly; it is
each file's only error): `atan2` 6, `asin` 5, `acos` 4, `atan` 3. The same refusal hits a plain
`var out = String(Math.acos(1));`, so neither the harness nor module-init is involved.

Cause: these four bodies are still the series formulas in `src/stdlib/math.ts` (`LEGACY_CORE_FUNCTIONS`), wrong
by up to 2.8e8 ulp (#7566, Finding 2). #7666 admits only `EXACT_MATH_LIBRARY` members as Prepared f64 leaves, on
purpose, so `planF64Leaves` selects no leaf for them and `missingIntrinsicMaterialization` reports the gap.

## Implementation Plan

#7566 slice 4. Measured yield: the 18 files above (sin/cos/tan, the other 14 of the group, are #7896).

- **Module**: `src/stdlib/math/inverse-trig.ts` (new), the place #7566's target structure gives it. It holds
  `Math_atan`, `Math_atan2`, `Math_asin`, `Math_acos` ported from V8's `src/base/ieee754.cc` (fdlibm `s_atan.c`,
  `e_atan2.c`, `e_asin.c`, `e_acos.c`), and two helpers each written once: `__math_atan_series` (the odd series
  both atan reductions use) and `__math_asin_rational` (the R(t) = p/q that asin's two ranges and acos's three
  share).
- **Reused**: the word helpers `__f64_hi` and `__f64_high_part` (`words.ts`), the registry and its callee closure
  (`index.ts`), the dialect conventions of `exp-log.ts` (high-word tests as comparisons of |x| with the double
  that has that high word), the accuracy test `tests/math-library.test.ts`.
- **Removed**: `ATAN`, `ASIN`, `ACOS`, `ATAN2` sources and entries from `src/stdlib/math.ts`; the
  `["math.atan"]` dependency of the `math.asin`, `math.acos` and `math.atan2` providers in
  `src/ir/runtime/manifest.ts`. The list duplicates the registry's `callees`, which both emission paths follow. For
  asin and acos it was stale (the ported bodies do not call atan, and the IR path refused an asin-only module with
  "did not materialize Math_atan"). For atan2 it is true but made every Prepared atan2 program throw #7674's
  invariant (`canonicalProvider` accepts no provider with dependencies). The rows left for unported members are
  #7674's, which now records this path.
- **Unchanged by design**: the Prepared path. A ported member becomes a leaf by joining `EXACT_MATH_LIBRARY`
  (#7666's structural admission).
- **Boundaries**: `scripts/compiler-boundaries.json` row for the new file, `unmigrated` / `mixed-needs-split` like
  its siblings.

## Acceptance criteria

- Correctness: `Object.is` agreement with node for each of the four members on the whole generated input set of
  `tests/math-library.test.ts`, standalone (one module per member), wasi and gc; inputs extended with the
  reference's range thresholds (0.4375, 0.6875, 0.975, 1.1875, 2.4375, 2^-27, 2^-57, 2^66) and 1,000 values
  in (-1, 1).
- Yield: the 18 files compile and pass on the Prepared lane.
- No regression: `built-ins/Math/**` on the ordinary standalone lane; prepared byte identity outside programs
  that call these members; acorn M1/M2; Node 25.
- gc: the JS environment shares the library bodies (#7566's "one implementation"), so a gc program that calls one
  of these members changes. Every changed sample binary is listed with its reason; owner OK needed before merge.
- Code quality: no body or helper twice; no file over 300 lines; no budget grant; the old bodies deleted here.
