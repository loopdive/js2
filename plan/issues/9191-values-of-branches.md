---
id: 9191
title: "An `if` that changes a number variable gives its value"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: performance
related: [7683, 9053, 9120]
depends_on: [9053]
---

# #9191 — An `if` that changes a number variable gives its value

[#9053](./9053-loop-parameters.md) turned number slots into values. A slot stayed where a read sees the join of two
branches: `if (v > max) max = v;`. Bounds-check elimination on the loop parameters needs those variables as values too.

## Measurements before the plan

Counted on main `41d010ca3`, 2026-12-25, in `slotsToValues` on the Prepared path, standalone. "Held by an `if`" counts
slots with at least one such join.

| | Number slots that stay | Held by an `if` | By `break` or `continue` |
| --- | --- | --- | --- |
| 21 benchmark programs | 48 of 201 | 25 | 0 |
| Acorn with its test driver | 49 of 158 | 38 | 3 |

What such an `if` joins: one slot in 119 cases, two in 7, three in 1. In 116 of the 119 it is an `if.stmt`.

## Implementation Plan

The ADR expected an `if` with several results. One result covers 116 of 127 cases, and the IR has that instruction, with
every pass and both backends knowing it. So no new shape:

- `src/ir/analysis/slot-ssa.ts`: a merge names the branch that it stands behind, as it names its loop.
- `src/ir/passes/slots-to-values.ts`: where a merge stands behind an `if.stmt`, that becomes an `if` whose arms give the
  two inputs of the merge. An `if` gives one value, so of several slots that it joins, the first one goes and the others
  stay slots. An `if` that already has a result keeps its slots.
- Quality: the rewrite of a merge stays one path (`valueOfMerge`), with a loop parameter or an `if` result at its end.

## Results

- The loop of `tests/fixtures/ir-text/loop.js` has no slot any more.
- Benchmark modules, both backends: 8 of 21 change, by -57 (`js2-btree-index`) to +25 bytes (`js2-raytracer`). Speed in
  V8 is the same within the noise. Like #9053, this is groundwork.
- `deadCode` searched the live values front to back until nothing changed, so a chain of n values took n rounds: 800
  `if (s > 900) s = 1; else s = s + 0.5;` in a row compiled in 17.9 s instead of 1.8 s. It uses a worklist now and takes
  2.3 s. The fixed point is the same one.
- Without wasm-opt, long rows of `if`s with one arm grow, because the empty `else` now hands the old value on: 2,500 of
  `if (n > i) s += i;` take 64,992 instead of 57,507 bytes. Rows with two arms and copies shrink.

## Review

By an agent with fresh context: 1,036 runs of random programs and 29 programs by hand agree with Node on both backends,
and compile times stay within the noise. Fixed: the predicate that also claimed the `if`s is split in two, the comment on
`IrInstrIf`, and the growth above was not mentioned. Not changed: `SlotMerge` keeps `loop` and `branch` as two optional
fields, because `loop` is read in six files that other open pull requests change.
