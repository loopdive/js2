---
id: 8702
title: "Number vectors: callbacks that write their parameter, and the value of pop and find"
status: backlog
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
parent: 8529
# Continues #8537, which is not on main yet.
related: [8379]
origin: "Limits found while building #8537"
---

# #8702 — Number vectors: callbacks that write their parameter, and the value of pop and find

## Problem

An array that provably holds only numbers is a plain sequence of f64 and its callbacks become loop bodies (#8537). Two common
patterns still keep the ordinary array of the realm (`array/reduce` takes seven times as long with it, measured 2026-12-23), and
a third one costs a boxed value:

```js
a.reduce((sum, x) => { sum += x; return sum; }, 0); // the callback writes its parameter
a.map((x, i) => x - a[i + 1]);                      // the callback reads another element of the array
const last = a.pop(); if (last !== undefined) sum += last; // stays a vector, but `last` is a boxed value
```

## Implementation Plan

1. **A written parameter.** `staysTheSame` in `src/ir/functions/in-place-callback.ts` refuses it, because the parameter is bound to
   the value the method passes. A written parameter gets a slot of its own per round, as a `let` at the start of the body would,
   and joins the proof of `dynamic/proven-numbers.ts`: every value written to it must be a number.
2. **An element read inside the callback.** The checker types `a[i + 1]` as `any` when the array has no declared type. The proof of
   the vector already knows the type of the elements. Ask it, not the checker, as reads outside a callback do.
3. **The value of `pop` and `find`.** A `const` whose uses are a comparison with `undefined` or a use as a number behind that
   comparison becomes an f64 and an i32 that says whether there is one. The rule for a missing element in
   `dynamic/vector-number-uses.ts` already lists these uses.

Measure each part first on programs of the parity corpus and of `benchmarks/suites`: how many arrays become vectors that are
none today. A part that hardly any program needs is not built; the number goes into this issue.

### Acceptance

- The three programs above are vectors, answers equal to JavaScript on both backends, also with NaN, -0 and an empty array.
- Random programs with written parameters and reads inside callbacks show no difference.
- No other module changes, Acorn 23/23 files and 2/2 API cases.
- Quality: no second list of allowed uses beside `vector-number-uses.ts`.
