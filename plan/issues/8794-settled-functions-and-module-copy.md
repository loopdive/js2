---
id: 8794
title: "The Prepared path repeats work on functions that did not change and copies the finished module"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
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
   same object, which hygiene has finished and the verifier accepted.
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

Two PRs, one per part.

1. `src/ir/prepared-program/program-middleend-ir.ts`: two `WeakSet`s of the call hold the functions hygiene no longer
   changes and those the verifier accepted; each step returns early for its own. IR is never changed in place, so the
   object stands for its content: a function a pass changed is another object and goes through both again. Hygiene
   stops after ten rounds, finished or not, and `simplifyCFG` merges one pair of blocks per round, so a function with
   many constant conditions needs the later rounds; it is not remembered until it is finished. The check of
   allocation provenance reads the registry, which later passes change, and still runs in each round.
2. `src/compiler/ir-program-presentation.ts`: the module is copied only where there are observations of the original.
   Without the copy the module holds single instructions and types that are constants of the compiler, shared by
   every compile of the process (probed: 24 unfrozen kinds in three programs). `widenNonDefaultableTypes`, the one
   step that rewrites in place, changes only slots with a type index, which no constant has. To pin with a test.

No new module, no option, no change of what the self-checks prove: with them on, the copy and the comparison stay.

## Acceptance criteria

- The programs of `scripts/prepared-byte-identity.mts` are byte-identical.
- The measurement above repeated on the PR's head.
- The existing finalization tests pass with the self-checks on and off.
- A test changes a function between two rounds: it is cleaned and verified again, and refused where it is broken.
- Quality: neither file grows by more than twenty lines.

## Result, part 1

2026-12-23, on main 295ffe8b:

- 805 of 805 programs of `scripts/prepared-byte-identity.mts` give the same line (760 modules, 45 refusals).
- `assert.js`, `sta.js` and `temporalHelpers.js` without `propertyBagObserver` (the calls with spread rewritten), eight
  interleaved runs: CPU 9.56 → 9.00 s (least), 9.82 → 9.37 s (median); wall 6.42 → 6.03 s (median); same bytes.
- Programs with 3 to 40 constant conditions, which need more than ten rounds, give the same bytes too. The first
  version remembered a function too early here; a review found it, and a test pins it.
- Four rows of `issue-3518-typed-middleend-controls` counted the repeated rounds. Two keep their numbers, with passes
  that return changed functions; the counter test expects 2 hygiene rounds instead of 4 in its other two.

## Result, part 2

2026-12-23, self-checks off as in production, against part 1:

- 805 of 805 programs give the same line, in one process and again with the second half alone, so no compile leaves a
  trace in what the compiles share.
- `tests/issue-8794-no-module-copy.test.ts` compares every object two compiles share before and after the finalizers.
  It fails where a step after the copy writes into one (tried with a mark on the shared empty block type). The first
  version of the test never reached the finalization; a review found it.
- The only step that writes in place here is `widenNonDefaultableTypes`: it puts a new value type into the slot of a
  signature, field, element, local, global or block type whose type is `ref` with a type index. The index is the
  module's own, so no such slot is part of a constant. Stamped allocations are refused with this finalization.
- The same source, eight interleaved runs: memory 710 → 658 MB (median peak), −7 %. CPU 12.82 → 12.71 s and wall
  8.56 → 8.40 s (median, on a loaded machine) are within the noise.
