---
id: 9238
title: "Prove array indexes from the code around them, not from one loop shape"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [8369, 8537, 8666, 9237]
depends_on: [9237]
---

# #9238 — Prove array indexes from the code around them, not from one loop shape

An array of numbers is a vector if every stored index names an element, and every element read either exists or is
used as a number. Two shapes proved that: `for (let i = 0; i < a.length; i++) a[i]`, and an index below a constant
number of pushes. Bubble sort, insertion sort, reversing, prefix sums and `a[a.length] = x` had neither. One such access
makes the array a hash table for the whole function, 20 to 40 times slower.

Measured on main `4a58c8e4a`, 2026-12-25, standalone: of 22 small programs, 16 used the hash table with a constant size
and 20 with the size as a parameter.

## Implementation Plan

A proof that starts at the access and walks back through the code, asking only for what this index needs.

- `src/ir/analysis/index-bounds/` (new) knows no arrays and no pipeline:
  - `claims.ts`: `x <= y + k` between two variables, lengths or zero, and "is an integer";
  - `values.ts`: what a claim about an expression asks of its operands;
  - `conditions.ts`: what follows from a condition that was met, or that failed;
  - `changes.ts`: what a store, a step, a push or a new array makes of a claim;
  - `proof.ts`: the walk. At the head of a loop the claim has to hold where the loop starts and after each round. A
    claim that comes round to itself is taken for proven, since every way round leads back in time.
- `src/ir/dynamic/vector-index-proof.ts` (new): what changes the variables and vectors of a function.
- `src/ir/dynamic/number-vector-elements.ts`: asks this proof in place of the two shapes.
- Removed: `leastLengthBefore`, `shrinks`, `greatestIndex`, `isBelowLength`. The count of pushes (`leastPushes`) stays,
  as what a loop adds to a length.
- Quality: one concern per module, no loop shape spelled out. Fail-closed: code the walk does not model proves nothing.
- Correct if random programs answer what the JS engine does on both backends, among them with NaN, fractions, negative
  and infinite arguments.

## What is easy to get wrong

- A bound holds for NaN too, as no comparison contradicts it. `NaN | 0` is 0, though: without another question,
  `if (!(n > a.length - 1)) a[n | 0]` read the first element of an empty array and trapped.
- A comparison that failed says something only if the other side is no NaN.
- The difference of two numbers past 2^53 is off by what was rounded, so one of the two has to be small.

## Results

Of the 22 programs, 18 with a constant size and 17 with a parameter are vectors now (before: 6 and 2). Best times in ms in
V8 (Node 22), 400 rounds over 5,000 elements or, for the sorts, 5 rounds over 400, 2026-12-25:

| | Main, WasmGC | WasmGC | Main, linear | Linear | V8 with the JavaScript source |
| --- | --- | --- | --- | --- | --- |
| swap neighbors | 59.4 | 2.5 | 83.0 | 3.1 | 2.8 |
| shift by one | 32.7 | 1.1 | 35.0 | 1.4 | 1.3 |
| store at `i + 1` | 25.6 | 0.9 | 25.6 | 0.9 | 1.8 |
| count down | 29.6 | 1.2 | 32.9 | 1.4 | 1.9 |
| reverse from both ends | 15.7 | 0.8 | 23.2 | 1.1 | 0.9 |
| bubble sort | 7.9 | 0.33 | 8.8 | 0.37 | 0.50 |
| selection sort | 6.9 | 0.35 | 8.0 | 0.30 | 0.38 |

- Still hash tables: an index that is itself an element (`h[a[i]]++`), values of `pop()` used as an index or a number
  without a test, `new Array(n).fill(0)`, `% n` with an `n` that may be a fraction.
- Compile time: Acorn is unchanged. A made-up function of 300 reads and 60 conditions takes 2.5 s instead of 1.4 s.
- About 4,500 random programs on both backends, with NaN, fractions, negative and infinite arguments, answer what Node
  does.

## Review

A fresh reader found wrong proofs that no random program had shown; each is a test now, and the generator writes such
code since:

- `break` and `continue` skipped the `finally` between them and the loop;
- the expression and the defaults in the head of a `for-of` were taken to change nothing;
- `[x = a[i]] = [(i = 50, undefined)]` runs from right to left;
- `i % 2.9` can be more than 1.9, and `(n + 1) - n` more than 1 for a fraction;
- each store far behind the end could open a new gap of 8 MB; the limit is absolute again;
- the walk ran out of stack in functions of thousands of statements; it has a greatest depth now.

It also found three helpers written twice. `alwaysEndsIn`, `jumpsTo` and `stepOf` now serve their older callers too.
