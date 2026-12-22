---
id: 8626
title: "Prepared path: the built-in caller compares by general `===` and reads arguments it does not use"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 8455, 8509, 8523]
---

# A cheaper built-in caller

A call through a value that is a built-in, `var f = Array.isArray; f(x)`, goes to `__realm_builtin_caller`. Since #8455 that
function is a ladder: it compares the callee with every built-in the program holds and calls the one that matches.

Two parts of the ladder cost time in every such call:

- Each comparison is a call of `__js_strict_eq`, the general `===`, which first tests for strings, numbers and other
  primitives. The right side is always an object of the realm, so a comparison of references gives the same answer.
- The caller reads three arguments in front of the ladder, where Function.prototype's `call`, `apply` or `bind` is a rung.
  Only those rungs use them; every shared function reads its own.

#8523 sends more calls this way: `f(o, "x")` with a built-in `f` went from 24.6 to 35.0 ms for 100,000 calls.

## What it could give

Both parts were patched by hand in the finished module of #8523 (2026-12-22, 19:38Z, 6 rungs, 3 million calls, 7 runs, shared
machine):

| Program | | #8523 | patched |
|---|---|---|---|
| `Object.getOwnPropertyDescriptor` through a value | fastest run | 660 ms | 527 ms |
| | median | 775 ms | 694 ms |
| `Object.defineProperty` through a value | fastest run | 785 ms | 619 ms |
| | median | 873 ms | 880 ms |

One of the two medians did not move, so the gain is not shown. The step is built only if a repeated measurement on a quiet
machine shows it in the median as well.

## Implementation Plan

| Module | Change |
|---|---|
| `src/backend/wasmgc/program/fused-property-numbers.ts` | The comparison of references exists: `readIdentityComparison`, rule `proven`, for a right side that is a built-in's getter. It is applied only where the left side comes from a property read. That condition goes: the getter alone proves the rule. |
| the same | A function without a property read is skipped today (`receiverPaths` answers `undefined`); the comparison has to be replaced there too. |
| `src/ir/program/dynamic-builtin-call.ts` | The function methods' rungs read the arguments in their answers, not in front of the ladder. |

The condition that goes (`src/backend/wasmgc/program/fused-property-numbers.ts` line 123, at 4e03f418be) is the last of three:

```ts
if (right?.op === "call" && identity.getters.has(index(right)) && fromProperty(ops, i - 2)) {
```

`fromProperty(ops, i - 2)` asks whether the left side comes from a property read. Line 108, `if (!paths) return fn;`, skips a
function that has no such read.

- No new intrinsic and no new helper: one condition less in the backend, one move in the IR.
- The rule holds for every value on the left: `===` with an object on the right is true only for the same object.

Acceptance

- Correctness: the test files of #7557, #7560, #8455 and #8523 pass. Typed output and the JS host byte-identical.
- Speed: calls of a built-in through a value get faster in the median; no loop gets slower.
- Size: no program gets larger.
- Quality: the number of identity comparisons in the code does not grow.

## Result

Not built.
