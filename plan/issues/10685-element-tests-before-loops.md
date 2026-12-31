---
id: 10685
title: "One check in front of a loop answers the tests of its array elements, on linear memory"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
es_edition: multi
goal: ir-full-coverage
depends_on: [9566, 10681, 10688]
related: [8599, 8495, 8394, 9659]
origin: "Project lead, 2026-12-26: SIMD and threads for JavaScript"
loc-budget-allow:
  # 2026-12-31: one optional field on the loop node, `isChecked`, with its comment (5 lines). The node types live in
  # this file; the passes behind the check have nowhere else to read what the check proved.
  - src/ir/core/nodes.ts
---

# #10685 — One check for all elements of a loop

## Problem

A loop over arrays that a function gets, `for (y…) for (x…) out[y * w + x] = from[(y - 1) * w + x] + …`, tests at
each access whether the array has the element. With the tests in it, the loop gets neither vectors (#8495) nor threads
(#9566), because a store is behind a branch. Measured 2026-12-31 on main c3ff185dab plus #10681, Node 22, four cores:
100 rounds over a grid of 400 × 400 take 33 ms, with 4 threads as well. V8 takes 39 ms.

## Implementation Plan

On linear memory, after `narrowNumbers` and before `divideLoops`:

| Step | Where | Reuses |
|---|---|---|
| What has to hold in front of a loop so that sums of products of its constants are whole, positive and in range, and two arrays different ones | `src/ir/analysis/loop-conditions.ts`, taken out of `divisible-loop.ts` (355 to 288 lines) | `loop-forms.ts`, `integer-polynomial.ts` |
| The program's question for that | `src/ir/passes/entry-check.ts`, taken out of `divide-loops.ts` (213 to 166 lines) | `ConstantsInFront`, `NewValues` |
| Which tests of a loop a check answers: `index < length`, where every pass gets to it | `src/ir/analysis/element-tests.ts` | `LoopConditions`, `onlyStoresElements` |
| The check and the two copies | `src/ir/passes/answer-element-tests.ts` | `withChecks` of #9659 (`checked-loop-copies.ts`), with the tests replaced by 1 |
| What the passes behind know: the loop is marked `isChecked`; its counter is one without a constant bound, and arrays from outside are different ones | `counted-loop.ts`, `element-dependence.ts` | |
| `y * w + x` is one term for all reads of `y * w` | `affine-index.ts` | |

- A loop is taken if it only computes and stores elements, and each of its tests stands where every pass runs it. A
  test behind a condition, in a loop of unknown length, or of an index that is no sum of products stays, and with it the
  loop as it is.
- If the check fails (an array too short, a width with a fraction, the same array twice), the old loop runs.
- `divide-loops.ts` and `answer-element-tests.ts` ask the same class. There is no second proof.

### Acceptance

- The results of JavaScript, bit for bit, also where the check fails.
- Same bytes for programs without such loops, and on WasmGC.
- No loop gets slower by more than the check costs once.
- Code quality: `divisible-loop.ts` and `divide-loops.ts` get shorter, nothing is written twice.

## Result

Measured 2026-12-31 on this branch (main c3ff185dab with #10681 and #10688), Node 22, four virtual cores, least of 15
runs in ms, with 1 and with 4 threads:

| Program | before | now | V8 |
|---|--:|--:|--:|
| grid 400 × 400, 100 rounds | 33 / 33 | 10.9 / 4.3 | 39 |
| matrix product 200 | 7.1 / 2.2 | 3.1 / 0.93 | 10.1 |
| n-body 1500 | 7.5 / 3.5 | 6.3 / 1.6 | 6.4 |
| axpy, 1M elements | 23.3 / 7.1 | 12.3 / 4.1 | 25.4 |

The matrix product is the plain triple loop of the source; the gain there is the missing tests.

Short loops, ns for one call with `n` passes, before and now:

| Loop | n = 1 | 4 | 16 | 60 |
|---|--:|--:|--:|--:|
| `b[i] = a[i] * 0.5 + b[i]` | 2.1, 4.0 | 5.0, 4.5 | 19, 9.5 | 75, 29 |
| matrix times vector | 2.9, 5.4 | 19, 12 | 228, 110 | 3413, 1400 |
| a loop that vectors cannot have (`b[i] = b[i - 1] …`) | 0.9, 3.3 | 4.6, 5.5 | 25, 19 | 140, 105 |

So the check costs about 2 ns once, which a loop of four passes earns back. Size: a function with such a loop has it
twice. Six such functions grew from 4,234 to 6,562 bytes. `CopyBudget` (400 instructions for each function) bounds it.

Checked:

- `tests/issue-10685-element-tests.test.ts`: four loops that get vectors and six that must not, each with 140 sets of
  sizes (zero, fractions, NaN, negative, past the end) and both with two arrays and with one array twice, and loops
  for threads.
- Random programs against Node: 86,400 calls on one thread (6 programs) and 86,400 with two real helpers and the least
  work for a division lowered to 4 instructions (6 programs). No wrong answer. This run found #10688.
- The 805 proving programs: same bytes on linear memory and on WasmGC as before this change.
- Tests of the neighbours (#8394, #8495, #9050, #9566, #9659, #10010, #10028): green but for
  `issue-9566-threads` "a call of a function that computes" and `issue-8394` "jams a nest over typed arrays whose length
  only the run knows", which fail on main c3ff185dab too.

Left for a next step: vectors over the passes of an outer loop (matrix and n-body on one thread are 3.1 and 6.3 ms,
the trial branch of #8599 had 2.1 and 3.3).

### Review

A reviewer with fresh context got the diff and this plan. About 190 loops written to break it (indexes past an i32,
fractions, NaN, one array under two names, views, mixed element kinds, steps, `<=`, calls, zero passes), each against
Node over 40 to 1,500 sets of arguments, with and without real helpers, and 28,800 calls of random programs: no wrong
answer, no trap, no crash. Nothing slower beyond the check. What they found by reading:

- Taken: the right side of a test is now held below 2^31 like the index (`mustFit`). "These two are one array, or have
  to be two" was written in `divisible-loop.ts` and again in `element-tests.ts`; it is `LoopConditions.areOne` now, and
  it also sees the arrays that the module knows by name, which the second copy had left out. `EntryCheck` takes the
  conditions with their constants as one argument. The cast in `answer-element-tests.ts` is gone. Comments in
  `counted-loop.ts` say what a checked bound is.
- Not taken: `answer-element-tests.ts` hands `withChecks` a loop without bounds to convert, so two of its fields are
  empty. The other way is a second pass that copies a loop behind a check, which is the duplication this issue removes.
- Known limit, as on main for #9566: arrays of different element kinds count as two. Views on one buffer get no vector
  code today (measured: such programs compile to a form that keeps vectors off).

After these changes: the tests again, 57,600 random calls, and 536 of the 805 programs with the same bytes.
