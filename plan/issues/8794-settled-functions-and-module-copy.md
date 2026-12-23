---
id: 8794
title: "The Prepared path repeats work on functions that did not change and copies the finished module"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7380, 8541, 8795]
---

# The Prepared path repeats work on functions that did not change and copies the finished module

## Problem

Compiling test262's `assert.js`, `sta.js` and `temporalHelpers.js` with an empty test takes 13 s of CPU after the
trap code of proxies is shared (#8541). Two parts of it change nothing in the output:

1. `optimizePreparedIrProgramIr` runs the hygiene passes and the verifier three times over every function: after
   lowering, after inlining and after the union pass. Most functions come out of the inliner and the union pass as the
   same object. Hygiene ran to its fixpoint on them and the verifier accepted them.
2. `beginPreparedPresentationFinalization` copies the whole module, so that `completePreparedPresentationFinalization`
   can prove the emitted one unchanged. With the Prepared self-checks off (#7380), as in every production compile,
   nothing is observed and the copy has no reader.

## Measurement

2026-12-23, main 7f8d7653 with PRs 8681, 8701, 8575, 8542, 8580 and 8601 applied; the helper's 14 calls with spread
in `super(…)` and `new` rewritten, since those are refused. Six interleaved runs each, 4 cores. The module is
byte-identical in all three.

| | CPU, least | CPU, median | wall, least | peak memory |
|---|---|---|---|---|
| as is | 12.6 s | 13.7 s | 9.1 s | 988 MB |
| settled functions skipped | 12.2 s | 12.9 s | 8.7 s | 988 MB |
| and no copy | 12.1 s | 12.4 s | 8.4 s | 919 MB |

## Implementation Plan

- `src/ir/prepared-program/program-middleend-ir.ts`: hygiene to its fixpoint and the verifier become one step,
  `settle(fn)`, which remembers its results in a `WeakSet` of the call. A function in the set is returned as it is.
  The three sites call `settle`; the pairs `validate(hygiene(…))` go.
- `src/compiler/ir-program-presentation.ts`: the module is copied only where there are observations of the original.
- No new module, no option, no change of what the self-checks prove: with them on, the copy and the comparison stay.

To check before coding: whether `analyzeEncoding`, which runs between the rounds and writes to the allocation
registry, can change what hygiene does to a settled function (constant folding and dead code read that registry).

## Acceptance criteria

- The programs of `scripts/prepared-byte-identity.mts` are byte-identical.
- The measurement above repeated on the PR's head.
- The existing finalization tests pass with the self-checks on and off.
- Quality: `program-middleend-ir.ts` has one step instead of two paired calls, and neither file grows by more than ten
  lines.
