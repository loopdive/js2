---
id: 10764
title: "Reads, stores, searches and concat of proven number arrays cost no more than they need"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: performance
sprint: current
related: [9115, 9313, 9479, 10111, 10720]
assignee: "ttraenkler/claude-number-arrays"
layer-budget-allow-middle:
  count: 90
  reason: "2026-12-31: written and reviewed before the budget landed. The lines are the copy for loops that end early, the shared int32 source and the comparison without a dynamic value; the duplicates found on the way are already out of the count."
---

# Reads, stores, searches and concat of proven number arrays cost no more than they need

## Problem

A program without a constructor of its own gets no proven arrays (#9115). Giving them to every program is the plan, but measured on main
383d9596e5 (2026-12-31) some loops are slower on a proven array than on an ordinary one. `for (…) if (a[k] === x) return k` over 100
numbers takes 78 ns on the ordinary array and 164 ns on the proven one, `a.concat(b)` 289 and 639 ns. Others gain less than they could.
The causes, found in the emitted Wasm:

1. `a[k] === x` makes the dynamic value of an element that may be undefined, and tests that.
2. A loop with `return` or `break` gets no copy for its usual turns (#9479), as leaving counts as an unknown effect.
3. "Is this f64 an int32", asked at each store in an array of int32s, uses `i32.trunc_sat_f64_s`. #9313 has a cheaper form, but only
   for the test by `f64.eq`; a store compares bits. `a[k] = v + k` takes 6.2 ns per element, 1.5 ns with that form.
4. A counter that is known to be an int32 (`for (let k = from; …)`) adds in f64 and converts back, which the next turn waits for.
5. `concat` and `...` append each array but the first element by element.
6. A growing vector fills its new room with holes, which nothing reads: a store behind the length makes the holes in front of it.

## Implementation Plan

1. `classes/sealed-values.ts`: `sameKnown` in place of `sameReference` for its two callers (`from-ast.ts`, `switch-dispatch.ts`). It also
   compares two numbers of which at most one may be undefined by `f64.eq`.
2. `analysis/usual-arms.ts`: `withRareExits` marks an arm that leaves the loop as a rare one, as the loop takes it once at most. The
   copy then leaves in front of it, and the loop as it was makes that turn. No other part of the pass changes.
3. `analysis/index-variables.ts`: `testedConversion` knows the test by bits too, so `passes/convert-indexes.ts` makes both cheap.
4. `numeric/int32-sources.ts`, used by `builder.ts` in place of its map of widened i32s: `int32s.emit` gives the i32 of a number that is known to be an int32, from the i32s that it is the sum of.
   `intoContent` uses it.
5. `classes/proven-array-forms.ts`: `GrowingArray.store` copies elements between the vectors of two arrays where neither keeps some
   elsewhere. `proven-array-copies.ts` keeps its loop for the others.
6. `runtime/wasmgc/values/vector-grow-store.ts`: new room is not filled, and grows by twice the size and 8, so a small array is copied
   fewer times. The price is room: one of 4 elements that grows takes 16 in place of 8. The kind of gap that nothing uses any more (`hole-global`) goes.

Acceptance: `tests/issue-10764-cheaper-number-arrays.test.ts` answers as the engine, its tests of the code fail on main, no case of the
measurement below is slower than on main, and the speed guard's programs are not.

Code quality: each change extends the function that had the narrower rule, and no pass is new.

## Result

Measured 2026-12-31 on 100 numbers (10,000 for the rows that say so) in a program with a class, main 50839c28ae against this change,
best of several runs in turns, ns:

| Loop | main | this change | V8 |
| --- | ---: | ---: | ---: |
| find by `===` and return, int32s | 164 | 58 | 26 |
| the same, fractions | 271 | 98 | 57 |
| `b.push(a[k])`, int32s | 739 | 361 | 111 |
| the same, fractions | 697 | 296 | 125 |
| `push` of 10,000 | 465 | 280 | 235 |
| `a[k] = v + k` | 600 | 129 | 43 |
| `indexOf`, `includes` | 117 | 43 | 52 |
| `concat` | 635 | 161 | 126 |

On linear memory: find 217 to 83, `push` 762 to 398, `concat` 1,129 to 121, `a[k] = v + k` 602 to 136. Loops with callbacks, `sort`, `reverse`
and `join` are as they were. The one row that got slower is an array of 8 that `push` makes: 27 to 35 ns in some runs, the same in others.

The speed guard finds no loss: Acorn 1.00 (WasmGC) and 1.02 (linear) times as long, Richards as fast as before. A shorter spelling of the
growth in `vector-grow-store.ts` took 8 % from Richards, because V8 then copies the function into its callers.

The review asked for one matcher in place of two for "is this number an int32" (`comparedNumbers`, `testedConversion`, now used by
`value-ranges.ts` too), and that is done.
