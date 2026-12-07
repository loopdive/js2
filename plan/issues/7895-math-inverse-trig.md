---
id: 7895
title: "Math library slice 4: Math.atan, atan2, asin, acos from V8's own algorithms"
status: done
created: 2026-12-06
updated: 2026-12-07
completed: 2026-12-07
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

## Result (2026-12-07)

Base: main c4019762. Node 22.23.5 unless stated; node 25.9.0 (CI's node) for the test files named below.

- **Accuracy** (`tests/math-library.test.ts`, extended input set): `Object.is` agreement with node for `atan`,
  `asin`, `acos` (unary set) and `atan2` (pair set) on standalone (one module per member), wasi and gc; same on node
  25. The fresh review ran about 2M further adversarial inputs per target (±40 ulp around every threshold, the k =
  55..66 band of atan2 in every sign combination, subnormals, random bit patterns): 0 disagreements.
- **Prepared** (census, real harness, 44 test262 files that mention these members): 18 `compile_error → pass`
  (atan2 6, asin 5, acos 4, atan 3), no other change. The 13 remaining compile errors are sin/cos/tan (#7896).
- **Ordinary standalone lane**, same 44 files: 40 pass, 4 skip, before and after.
- **Prepared bytes** (`scripts/prepared-byte-identity.mts`, 805 programs): identical.
- **acorn** M1 and M2: 865 checks, run completed, exit 0.
- **Tests**: the 20 test files that use these members, one process each, base vs head. Changed: the four that pinned
  the old refusals or the `math.atan` dependency (3526-manifest, 5105, 7564, 7666), updated here. Red on base and
  unchanged: 2856, 2984-alias-receivers, 3522, 4576.
- **gc / wasi bytes** (`scripts/byte-diff-corpus.mts` sample: examples on default and wasi, every 20th test262 file
  on default): 1366 of 2226 compiled binaries change, 505 fail to compile the same way on both sides. A binary
  changes exactly when its base module contains `Math_atan`, `Math_atan2`, `Math_asin` or `Math_acos` (checked on
  all 2226: 0 exceptions). Almost all of them do not call these members: the realm global object seeds the `Math`
  namespace with every library body as a closure (#7897). Size delta: min +342 B (`builtins.ts`, which calls them),
  median +943 B (1335 binaries), max +1433 B (`nm_js2wasm_node_process.ts` on wasi). #7566 slice 1 and #7665 changed
  the same set; their byte checks covered hand-picked programs only.
- **Review**: fresh adversarial review, CHANGES REQUESTED on quality only (overwrite chains instead of the
  reference's if/else, sibling layout, comments, the half-dropped manifest list); fixed in this PR, the manifest
  list's remainder recorded in #7674.
