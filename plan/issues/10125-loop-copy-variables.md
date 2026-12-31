---
id: 10125
title: "Loops over arrays: an integer counter in the copy on Numbers, a short write to an element"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: loops
goal: npm-library-support
sprint: current
---

# #10125 — Loops over arrays: an integer counter in the copy on Numbers, a short write to an element

## Problem

`function sum(list) { let s = 0; for (let i = 0; i < list.length; i++) s += list[i]; return s; }` has a copy that takes
the elements as Numbers (#9074). It took 9.8 ns per element, more than the general loop (4.6 ns). The copy shares the
variable `i` with the general loop, whose `i` may be any integer up to 2^48. So `i` stays an f64 in both, and the copy
converts it with `i32.trunc_sat_f64_s` in every pass. In V8 14.1 (Node 25) and in Node 24 that conversion makes each pass
wait for the one before: a loop of nothing else takes 9.3 ns per pass, and 1.2 ns with an i32 counter.

`list[i] = x` calls `js.object.set-index`. Binaryen inlines `arrays:dense:fill` into it, which has no other caller and
which only a write behind the end of an array needs. That makes 439 bytes of a function that V8 would inline.

## Implementation Plan

- `src/ir/program/guarded-number-loops.ts`: the copy on elements writes to variables of its own. Where it ran to its end,
  the variables of the function get their values; where it was left, they still have the ones from before the loop. This
  replaces saving and restoring them. `narrowIntegers` then finds that the copy's counter is an int32.
- `src/optimize.ts`: `arrays:dense:fill` joins the functions that Binaryen does not inline into their one caller.
- No new pass, no new kind of instruction. Accepted if every result agrees with node and the npm packages do not get
  slower.

Tried and dropped: another conversion from f64 to i32 everywhere (add 2^52 + 2^51, take the low word, compare, fall back
to the saturating one). It is as fast in the loop above, but gives the 125 npm calls 1.002 on average and 0.4 % more code.

## Results

2026-12-27, Node 25.9, main 355fd64f3 against this change, ns per 100 elements that are small integers:

| Loop | Before | After |
|---|---|---|
| `for (let i = 0; i < list.length; i++) s += list[i]` | 901 | 124 |
| the same up to a parameter `m` | 567 | 430 |
| the largest element | 492 | 391 |
| `while (i--) s += list[i]` | 626 | 628 |
| `b[i] = a[i]`, 100 times | 1628 | 1383 |
| `b[i] = i` | 733 | 701 |
| `b[i]++` | 1111 | 1139 |

Sample calls of 20 npm packages, both builds in one process: 47 calls take 1.004 times less on average, from 0.91
(`cookie`, `kind-of`) to 1.12 (`hash-sum`, `extend`); single calls vary by as much between two runs. Their size is the
same (71 bytes more in 4.28 MB).

A review with fresh context found no wrong result: 60 random programs with 804 copies agree with node. It found that three
of the first four tests had no copy to test; each now fails where the copy's variables are not handed back.

Not covered by a test: the function that is no longer inlined. Its effect is the size and speed above. Test262 was not run
locally.

Left for later: `var i; for (i = 0; …)` gets no copy at all, because `i` is a value of unknown type from its declaration
on. Older packages are written that way.
