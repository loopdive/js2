---
id: 11006
title: "A loop along a row of a table looks up the row in every pass"
status: done
created: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [10111, 10786, 10837]
layer-budget-allow-middle:
  count: 20
  reason: "2027-01-01: the copy of a loop learns a new kind of steady read and the two tests it needs; nothing in the two files does that already, and they have no dead code to take out"
---
# #11006 — Rows of tables

## Problem

    for (let k = 0; k < n; k++) s += a[i][k] * b[k][j];

`a` is proven to be an array of arrays. Neither `a` nor `i` changes in the loop, but each pass reads the row `a[i]` again,
asks whether it is there, casts it, and reads where its elements are and how many.

Measured on 2027-01-01, main 5866bfbc5, Node 22, ms per run, best of up to 60: a product of two tables of 120 x 120 takes
3.9 in V8, 7.3 on WasmGC and 6.7 on linear memory. With `const row = a[i]` written in front of the inner loop by hand it
takes 5.5 and 4.5. So the lookup is worth about a quarter to a third of the time.

Tried and given up: rows as typed references instead of dynamic values gains 0 to 8 %.

## Implementation Plan

The copy of a loop for its usual turns (`separateUsualTurns`, #10111) already does once what answers the same in each turn.
An element of an array did not count, nor did the view of it as a dynamic value, so nothing behind them did either.

- `analysis/steady-steps.ts`: a `vec.get` whose array and index stay the same is steady if the turn stores no element, and
  so is each view of a value. One predicate says what may fail and is tested in front.
- `passes/usual-turns.ts`: the copy asks for the element itself in front of the first turn. The turn may know that the
  index fits only from a test that it makes each time (`if (i >= limits[k]) throw …`), or from what it did before the read.
- An element may be a hole. What is read from it (the cast, its fields) is steady only in front of every step that can end
  the turn early: in `if (k > 3 || row === undefined) break` one test that changes with `k` guards the row too.
- No new pass, no new analysis, no change to how arrays are laid out.

Acceptance: the three programs below are no slower, the product of tables is as fast as the one written by hand, and random
programs with tables answer what Node does on both memory models.

## Result

ms per run, same machine, before and after:

| program | V8 | WasmGC | linear memory |
| --- | --- | --- | --- |
| product of tables | 3.9 | 7.3 → 5.4 | 6.7 → 4.5 |
| game of life | 4.1 | 7.9 → 7.8 | 11.9 → 11.8 |
| longest common subsequence | 12.7 | 12.3 → 12.4 | 10.7 → 10.6 |

Random programs with tables of uneven rows, holes, guards and stores agree with Node: about 360, a third of them with such a
read. The review found the case of the combined guard, which trapped; it is a test now.

## What is left

- A loop that stores an element of any array reads the rows in each turn, because all elements count as one kind of memory.
  A kind for each type of element would tell a row of numbers from the table that holds the rows.
- The rows in the game of life are found with a remainder, and its innermost loop has three turns only.
