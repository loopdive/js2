---
id: 8941
title: "A boolean variable that is set to a comparison in a loop becomes a number"
status: ready
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: variables
goal: ir-full-coverage
sprint: current
related: [3741, 1930, 8933, 8934]
---

# #8941 — a boolean variable that is set to a comparison in a loop becomes a number

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). On the Prepared path, on WasmGC and linear memory:

```js
function f(n) {
  let c = n > 1;
  for (let i = 0; i < n; i++) {
    c = i >= 2;
  }
  return JSON.stringify({ c });
}
f(3); // Node: {"c":true}, js2: {"c":1}
```

| What the function does with `c` afterwards | JavaScript | js2 |
| --- | --- | --- |
| `JSON.stringify({ c })` | `{"c":true}` | `{"c":1}` |
| `[c][0] === true` | true | false |
| `c === true` | true | false |
| `typeof c + c` | booleantrue | run-time abort: `'+' operand f64 has no ToString` |
| `return c` | true | the compiler throws `PreparedIrProgramInvariantError` |

It takes a first value that is a comparison and only comparisons as later ones. `let c = false` first, a property, an array
element and a module variable are right.

## Cause

`isCanonI32Lowerable` (`src/ir/analysis/i32-slots.ts`) answers true for `<`, `<=`, `>` and `>=`, because their result is an i32 0
or 1. `planI32Slots` takes that as "an exact int32 number" and gives the variable an int32 slot, which every read turns into
an f64. The type boolean is lost.

Checked: with that line answering false, all seven programs that were tried are right. The cost for other callers was not measured.

## Implementation Plan

- `planI32Slots` must not plan a slot for a variable that holds a comparison. The question "is this value an i32 on the machine" and the
  question "is this value an int32 number" are different; the slot plan needs the second.
- Look at the other callers of `isCanonI32Lowerable` in `src/ir/from-ast.ts` and `src/ir/arrays/`: those that compare or store the
  value as a number need the second question too. If all do, remove the arm for comparisons.

## Acceptance criteria

1. Every row of the table answers as Node does, on both backends.
2. The bytes of the number loops of `tests/issue-8891-integer-words.test.ts` do not change.
