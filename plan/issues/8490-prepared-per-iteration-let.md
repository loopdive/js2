---
id: 8490
title: "Prepared IR path: a closure over the `let` of a `for` head keeps the copy of its iteration"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: closures
goal: ir-full-coverage
sprint: current
depends_on: [8489]
related: [7354, 8489, 8477]
---

# #8490 — `for (let i = 0; i < 3; i++) fs.push(() => i)`

## Problem

After #8489 a closure shares any written local, except the `let` in the head of a `for`: `i++` writes it, and each
iteration has a copy of its own (§14.7.4.4 CreatePerIterationEnvironment), which nothing modelled. A closure over it was
refused by name. A getter or setter in an object literal was not: it shared one cell of the whole loop and answered the
last value (`3,3,3` where node answers `0,1,2`, measured on main b8631823f1).

## Implementation Plan

One module next to the shared-binding rule, `src/ir/functions/loop-iteration-bindings.ts`. The head keeps its slot, which
the condition and the update use as before. The body gets a binding of its own when it starts:

- **copy**, where only the head writes the name: the slot's value. The loop does not change, and no cell is made.
- **cell**, where the body or any function in it writes the name: a new cell filled from the slot, whose value goes back
  to the slot at the start of the update buffer. Every way into the update passes there, `continue` with a label too;
  `break`, `return` and a throw leave the loop, where nobody sees the slot any more.

`lowerForStatement` calls it in two places and holds none of the rule. The update runs on the head's bindings, not on the
body's. A counter whose cell a function may write is not promoted to `i32`.

A closure in the head (first part, condition, update) stays refused by name. 7 files of test262 have one that this
rule concerns, six of them at the top level of the script.

A write in a parameter list (`(a, b = (a = 7)) => a`) to a parameter without a slot threw out of the compile and took the
whole file with it. The one place that raises this now refuses the function by name
(`refuseParameterListWrite`). A parameter that has its slot while the list is bound, because the body writes it and no
closure shares it, stays right as on main. For a class member the refusal is still the program's.

Quality criterion: `lowerForStatement` does not grow by more than the two calls.

## Result

Measured on #8489's code against this change, 2026-12-22.

- The 36-program table of #8489: 23 → 30 print as node does; the six left are refused by name.
- The 143 test262 files with a written local that a closure shares: 9 → 13 pass, none is lost.
- All 805 rows of `scripts/prepared-byte-identity.mts` keep their bytes; no row holds such a loop.
- 389 small programs about closures, loops, parameters and keys: 120 → 164 print as node does, none lost.
- 33 programs that write a parameter in its list: 17 threw out of the compile and are refused by name now; the ones that
  printed as node still do.
- 20 million iterations that each make a closure and call it: 929 ms with the head's `i`, 926 ms with a `const` of the
  body in its place. A loop without a closure is unchanged (75 ms, 79 ms before, same bytes).
- With the pull request that lets a generator's frame hold a cell (#8348) merged in, nine generator programs that share a
  cell across a `yield` print as node does.

## Merge with main (2026-12-24)

A review found a wrong answer in generators and async functions: `for (let i = 0; i < 9; i++) { yield () => { i = 9; }; }`
went on after the write. The cell is made in the body and read once more before the update, but the frame's planner
counted readers in the body alone and moved the cell into the closure's helper. `suspending-state-graph.ts` now names the
values the update reads when it walks the body. Test rows with `yield` and `await` guard it.
