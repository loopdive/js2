---
id: 10686
title: "A quick build ends the type analysis sooner"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9354, 9445, 10024]
---

# #10686 A quick build ends the type analysis sooner

## Problem

`--prefer quick-build` leaves the optimizers out, for a program that ends soon. The object flow, which finds the types, still follows up
to 2,000,000 calls (`MOST_CALLS`). json5 in one file (1,737 lines) took 3.2 s before object literals became structs (#9611) and takes 6.9 s on
main at c3ff185da4. The profile of a warm compile shows 3.6 of 7.1 s in `knownTypesOf`.

## Implementation Plan

- `BuildLimits` in `src/shared/contracts/build-preference.ts` says what a build spends. The number of calls moves
  there as `analyzedCalls`, 20,000 for a quick build.
- `GivenUp`, which all analyses of one compile share, gets the preference and holds the number. `programTypes`, the proofs and the
  analysis of one file read it there. No new parameter goes through the layers.
- The analysis for the types of the exports (`exportTypes`, `src/ir-option/compile.ts`) keeps the full number in every build: they are the
  interface of the module, which a preference must not change. The strict entry, which `js2` and test262 use, does not run it.
- An analysis that ends early has no answer, as before: the program then keeps its general code.

Acceptance: a quick build of json5 is faster, programs under the limit keep their bytes, all other builds are unchanged.

## Result (2026-12-31, 4-core cloud container, Node 25.9)

CPU time of a warm quick build, median of four, two alternating runs, main | this change: json5 6.6 and 7.1 s | 3.7 and 3.9 s. Three short
programs have the same bytes and the same time. With 1,000 calls json5 took 3.7 s, with 100,000 4.1 s. Octane's programs need up to 6,000 calls,
so they keep their types.

Run time in a quick build, two runs each, 20 rounds, main | this change: earley-boyer 14.2 and 14.7 | 15.4 and 14.6 s, raytrace 1.09 and 1.18 | 1.11 and 1.08 s,
deltablue 0.20 and 0.21 | 0.22 and 0.20 s. That is within the noise.

Tried without gain: leaving out the passes that make second versions of the code (guessed parameters, unrolled recursion, checked loop
bounds, grouped iterations) in a quick build.

`tests/issue-10024-given-up-flows.test.ts` failed on main since 6aa2394e29: with two files, `main.ts` is analysed alone as well, once. Its
expectation says so now.
