---
id: 8512
title: "Array.prototype.shift, unshift and at on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: implementation
area: ir
language_feature: array-methods
goal: ir-full-coverage
related: [8409, 8500, 8501]
# 2026-12-22: three names in NATIVE_ARRAY_PROTOTYPE_ALGORITHMS (#8512). The catalog is the list itself; there is
# nothing to split. The one row of `try-array-shift` stands in the table of the realm's contracts.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8512 -- Array.prototype.shift, unshift and at on the Prepared path

## Problem

On main b8631823f1 the Prepared path has no `shift`, `unshift` or `at`: `[1, 2].shift()`, `a.unshift(0)` and
`[1, 2].at(-1)` are refused ("dynamic operation js.closure.call:0 in a program that creates no function value"), or trap
without a name in a program that holds a function. `%TypedArray.prototype%.at` aborts by name.

## Implementation Plan

- `at` (§23.1.3.1): `dynamic-array-at.ts`, over `ElementsOf` as `includes` and `indexOf`, so Array.prototype and
  %TypedArray.prototype% share it. Its position is a relative index without the clamp: `relativePosition` in
  `dynamic-number-steps.ts`, which shares the choice by sign with `relativeIndex`.
- `unshift` (§23.1.3.37) is `push` after a move: the length, the count, the limit 2^53 - 1, the Sets of the arguments and
  of `length` are the same steps. `dynamic-array-push.ts` becomes one algorithm (`insertArguments`) with the place of the
  first argument as parameter; its own copy of the walk over the arguments goes, for `callArguments`.
- `shift` (§23.1.3.27) and `unshift` move an element with one helper (`moveElement`): HasProperty, Get and Set, or the
  deletion for a hole.
- `shift` of a dense array of plain data is the realm's (`js.object.try-array-shift`), next to `try-array-pop` and with
  its guards. It first collects the entry of every index and changes nothing before all are proven own, writable data.
  With every index present, no step reaches the prototype, so there is nothing to prove about the chain. pop and shift
  share the call and its fallback (`unlessRemovedByRealm`).
- Quality criterion: no second copy of push's steps, of the relative index or of pop's guards.
- Correctness: holes, getters and setters, array-likes, frozen and String receivers, and the length limit answer as
  node; programs without the three names keep their bytes.

## Result

Measured 2026-12-22 against main 8e571d10f4.

- The nine cases of `tests/issue-8512.test.ts` agree with node.
- 81 test262 files (the directories of `shift`, `unshift` and both `at`, and every other file that calls `.shift(` or
  `.unshift(`), real harness: 15 pass before, 71 after. 56 gain the pass, none loses it.
- The ten that do not pass: `Function(…)` from text (4), a built-in the realm cannot call through a value (2), `unshift`
  with arguments on a String (1), a spread argument in a call through a value (1), and two that fail in `every` of a
  BigInt array and in `TypedArray.from`.
- Bytes: six programs with `push`, `pop`, `concat`, `find`, `slice` and a TypedArray keep theirs exactly.

### Cost

A realm array keeps its elements in the property table, so a `shift` visits every element. Measured with a program that
fills an array of n elements and then shifts until it is empty, best of two runs on a loaded machine:

| Program | Without the realm's shift | With it | node |
|---|---:|---:|---:|
| fill 1,000, shift all | 141 ms | 63 ms | 1.5 ms |
| fill 4,000, shift all | 3,163 ms | 691 ms | 6 ms |
| fill 16,000, shift all | not run | 15,062 ms | 59 ms |
| 1,000 times `push`, `shift` at length 16 | 0.8 ms | 0.6 ms | 1.4 ms |
| 100,000 times | 147 ms | 22 ms | 4 ms |

Node's 4 ms are of the loop inside a function; as a script in a new context, whose globals are slow, it takes 244 to
303 ms. A queue whose first element is `null` misses the realm's shift every time (83 ms for the 100,000 rounds), since
`null` is also its signal for a miss. A long queue stays quadratic: 100,000
elements were not run; from the 16,000 row they would take some ten minutes. The cure is dense storage (#8409), where a
shift is one copy of a block; the realm's shift has to be taught it when that lands. `unshift` has no fast path.

### Not covered

- `at` of a String (`"abc".at(-1)`) is String.prototype's and still missing.
- `at`, `shift` and `unshift` borrowed for a String or a String object abort by name, as `slice` and `find` do.
- `unshift` with arguments on a String aborts by name, as `push` does.
- A receiver that is a Proxy with traps: "call of a Proxy".
