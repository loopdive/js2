---
id: 8998
title: "A function that ends in while (true) answers a value of any type"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: loops
goal: ir-full-coverage
sprint: current
related: [5165, 8886, 8997]
---

# #8998 — a function that ends in `while (true)` answers a value of any type

## Problem

`search(node, key)` of the B-tree benchmark ends in a loop that only its `return`s leave:

```js
function search(key) {
  let node = root;
  while (true) {
    …
    if (NODE_LEAF[node]) return -1;
    node = NODE_CHILD[node * 16 + idx];
  }
}
```

Each `return` answers a number, but the analyses that decide whether a function answers one (`functionBodyAlwaysTerminates`) do not
know that control never reaches the end of the body. The result is a boxed value of any type, and so is each parameter of a function
whose result nobody can prove. The module then carries the generic operators of the runtime: 85,860 bytes for btree-index
(linear memory, after wasm-opt, main `846f2521a`).

The selector has the right question already: `loopNeverFallsThrough` in `src/legacy/ir-bridge/selection/select.ts` (#5165).

## Implementation Plan

- Move the question out of the selector into `src/ir/control-flow/endless-loops.ts` as `neverCompletes(statement)`. Its two scans for
  a `break`, one for the loop itself and one for what is nested in it, differ by one flag and become one function. The set of
  labels goes: the loop in question has no label, so a `break` with one leaves a statement inside.
- `functionBodyAlwaysTerminates` asks it for the last statement, next to `switch` and `try`.
- `annotate:ir` analyzes a program without what the front door asks for (`numberParameters` and others), so it shows other types than
  the compiler uses. Both take them from `src/compiler/prepared-source-analysis.ts`.

## Acceptance criteria

1. A function that ends in `while (true)`, `for (;;)` or `do … while (true)` without a `break` out of it answers an f64 where each of its
   `return`s does. One with a `break` out of it still can answer `undefined`. So can a loop with a label, which the builder does
   not take at the end of such a function, and `while (1)` and other ways to write the condition.
2. Both kinds answer as the JS engine does, on both backends.
3. Code quality: one definition of the question, and the selector gets shorter. The options of the analysis stand in one place.

## Result (2026-12-24)

| btree-index, linear memory | before | now |
| --- | --- | --- |
| Module after wasm-opt | 85,860 B | 8,256 B |
| Time compared with V8 | 2.55 | 2.52 |

Main is `846f2521a`. The other five programs do not change. The time stays, because the hot loops hold numbers either way; the search still converts its
int32 arguments to f64 and back.

The view of a program's types (`tests/fixtures/type-view/report.*`) now knows, as the compiler does, that two parameters without an
annotation are numbers.

## Tests

`tests/issue-8998-functions-that-end-in-a-loop.test.ts`: the result type of eight functions, four that never complete and four that can,
and what each answers on both backends. `describeNumberPrograms` takes functions of the module beside a body now: one inside of
another function is a closure, whose parameters and result have any type.
