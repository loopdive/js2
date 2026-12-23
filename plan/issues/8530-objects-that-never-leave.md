---
id: 8530
title: "Do not create objects that never leave their function"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: l
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: objects
es_edition: multi
goal: performance
parent: 8529
related: [747, 1587, 8379]
assignee: "ttraenkler/claude-escape-analysis"
origin: "Project lead, 2026-12-22: save memory where the lifetime is proven, part 1"
---

# #8530 — Do not create objects that never leave their function

## Problem

An object that provably never leaves its function needs no memory: its fields can be local variables. The IR has an analysis
for that (`src/ir/analysis/escape.ts`, #747, built on `ownership.ts`), but nothing uses its answer, and it is off.

## Measure first

On the state after #8536 and #8537, which remove many allocations. For each program in `benchmarks/suites` and for Acorn:

- allocations and bytes in one run, per type and per place in the source;
- the share whose object never leaves its function, by the existing analysis, and by the most it could ever prove (counted
  at run time: the object is unreachable when the function returns).

**If the share is small, nothing is built.** Then this issue records the numbers and the reason.

## Measured (2026-12-23, main d2e797ed)

Compile-time census of every object literal, array and closure on the Prepared path, after inlining: in Acorn 8.16.0 and in
the `array`, `string` and `mixed` suites **none** can become locals. Each leaves through a call by value, a computed key,
`this`, a throw or a field of another object. By the rule above nothing would be built. The project lead decided on
2026-12-23 to finish the analysis all the same; small helper objects in ordinary code do gain. For the programs above the
gain has to come from #8531.

Two findings on the way:

- The analysis was wrong in places: an instruction it did not know counted as harmless.
- It never saw a JavaScript literal. On the Prepared path that is a chain of realm calls without an allocation id.

## Implementation Plan

Target structure:

- `src/ir/analysis/operand-fates.ts`: one table, what an instruction does with each operand. A kind without a row lets go of
  its operands. `ownership.ts` and `escape.ts` both ask it and lose their own switches and walkers.
- `src/ir/passes/scalar-records.ts`: the pass for JavaScript literals, with a proof of its own. It lists the uses that need no
  object (read or write of a field the literal defines, a question about the kind); any other use keeps the object. The
  analysis cannot answer for it: to the analysis every realm call lets go of its operands.
- `src/ir/core/node-questions.ts`: two questions several passes ask (the intrinsic a call names, whether a function
  suspends), each written out more than once before.
- `program-middleend-ir.ts` runs it after inlining, before the choice of the backend.

Quality criterion: one table instead of two switches, fewer lines in the two analyses than before, no backend knowledge.

Functions that suspend keep their objects.

## Result

Optimized standalone module, 300,000 passes, Node 22.24, container with 4 cores, one run each:

| Program | before | after |
|---|---|---|
| `{dx, dy}` read in a loop | 25.5 ms | 1.7 ms |
| the same with a field written | 40.5 ms | 11.2 ms |
| a literal inside a literal | 49.7 ms | 8.0 ms |
| the literal comes from a function that is not inlined | 32.5 ms | 31.8 ms |

- A list of 800 object literals, none of which can go: 5.7 s to compile before, 5.6 s after. The first version of the pass
  looked through the rest of the function for each literal and took 9.9 s; the review found it.
- Acorn: the standalone module is byte-identical, compile time unchanged (46.8 s and 46.5 s of processor time).
- Random programs, standalone against Node: 3,400 comparisons with the first version and 1,630 with the final one, no
  difference. The generator is not in the repository.
- test262 on the Prepared path, 400 files with object literals: 367 pass. The other 33 fail on main 150b81f6 as well.
- The ways out have rows in `tests/issue-8530-local-records.test.ts` or `tests/ir/escape-analysis.test.ts`.

The corrected analysis itself still has no user that changes the output. Its first will be #8531 or facts about parameters:
a function that adds up a proven number array takes 0.47 ms for 100,000 elements, and 97 ms when a helper does the adding,
because an array that is passed on stays a realm array (#8369; optimized standalone, best of 5, same container).

Not covered: arrays, a literal that passes a merge or a variable that holds different objects, a literal made by a function
that is not inlined, and summaries of what a called function does with its parameters. The summaries come with #8531 if
that needs them. On linear memory the Prepared path takes object literals only once the backend PR 8524 is on main; there the pass
is not tested yet.
