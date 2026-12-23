---
id: 8829
title: "Prepared path: a sloppy function tests its receiver once, the rare receivers share one function"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
related: [7354, 7737, 7777, 8474, 8585, 8841]
---

# #8829: one receiver test per sloppy function

## Problem

Every sloppy function that reads `this` starts with OrdinaryCallBindThis (§10.2.1.2). The legalization of
`dyn.current_this` wrote all of it in place: eight type tests to find out that the receiver is an object (an object is
"none of the other kinds"), then an arm per primitive that makes a wrapper, and two that initialize the realm and read
the global object. The usual receiver, an ordinary object, passed all eight tests at each call.

Octane's richards has 42 such functions, deltablue 69.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/program/dynamic-this-binding.ts` | new: `dynamicCurrentThis` moves here from `dynamic-function-operations.ts`. The site asks `js.object.is-ordinary-carrier` (one `ref.test`, already there for property reads) and keeps the receiver where it holds. `sloppyThis` is the former chain, written as one `answeringProxies.kindChain` (`toObjectOf` keeps an object) |
| `src/ir/program/to-primitive-variants.ts` | one row: the shared function `__bind_this`, lifted by the mechanism of #7777 |
| `src/ir/program/dynamic-value-legalization.ts` | one row: its body is `sloppyThis` |

No new mechanism and no change of the realm. A Symbol, a BigInt, a proxy and a function are not subtypes of the ordinary
object, so each reaches the former chain. A program without an initializer shares no function and writes the chain in
place, after the same test.

Acceptance: receivers of every kind bind as in node; the wrapper of a primitive is new at each call; a program holds one
`__bind_this`; strict functions do not call it.

## Result

CPU time per run, node 22.24, interleaved rounds in separate processes, median (minimum) in ms. Both sides hold the fix of
#8841, without which most of the back-end's specializations are off on `3151f56d15`; 15 rounds.

| Bench | Before | After | Median | Bytes |
|---|--:|--:|--:|--:|
| richards | 4.25 (3.94) | 3.89 (3.59) | -9 % | 247,230 → 241,276 |
| deltablue | 12.21 (11.38) | 10.48 (10.12) | -14 % | 302,939 → 293,052 |
| crypto | 308 (293) | 304 (295) | none | 649,789 → 633,270 |
| splay | 16.02 (15.13) | 15.35 (14.48) | -4 %, close to the noise | 217,395 → 214,595 |

Without the fix of #8841 (11 rounds): richards 6.99 → 6.69 (-4 %), deltablue 16.21 → 15.25 (-6 %).

On main `63868a62c8`, which has that fix (13 rounds, crypto 7, a less quiet machine): richards 4.24 (4.04) → 3.95 (3.52),
deltablue 9.87 (8.92) → 9.10 (7.79), crypto 322 (301) → 304 (298), splay no change; bytes 241,949 → 235,995,
298,472 → 288,585, 638,409 → 621,890 and 213,243 → 210,447.

`tests/issue-8829-shared-this-binding.test.ts` has 11 rows. Three fail on the base: the two that count the program's abort
sites and the one that reads the sharing. `issue-7354-c2`, `issue-7737`, `issue-7732`, `issue-7934`, `issue-7844`, `issue-7609` and
`issue-7777` pass. The others pin the behaviour and pass on both. A Symbol or BigInt receiver still
ends at the run-time abort (#8752 gives them their object).

On main `4457040f2b` the single chain in `sloppyThis` was compared with the former test for objects before it (7 rounds,
minimum): richards 3.30 → 3.28, deltablue 7.27 → 7.30, splay 10.0 → 10.1, all within the noise; 22 bytes less.
