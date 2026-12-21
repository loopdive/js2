---
id: 8359
title: "Math.sumPrecise on the Prepared path"
status: in-progress
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7883, 8262, 8331]
assignee: "ttraenkler/sendev-builtins"
loc-budget-allow:
  # #8359, 2026-12-21 (+6). Three contracts need one row each in the exhaustive source binding table, plus the
  # dependency they bind and its import.
  - src/backend/wasmgc/resources/native-source-objects.ts
  # #8359, 2026-12-21 (+2). The predicate that replaces the `pow` special case: its import, and the call site's
  # second line.
  - src/ir/from-ast.ts
---

# Math.sumPrecise

ES2026 §21.3.2.34: `Math.sumPrecise(items)` iterates `items`, requires every value to be a Number, and answers the
exactly rounded sum. The catalog lists the function, but nothing implements it: the front end refuses a direct call
("Math.sumPrecise not in IR whitelist") and a call through the value is the run-time abort.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, CI settings, run on 2026-12-21, the 10 files of
`test/built-ins/Math/sumPrecise`: 4 pass (`length`, `name`, `not-a-constructor`, `prop-desc`). The run was on the
#8331 branch merged with main `ff5b260c18`, which does not touch Math.

| First failure | Files |
| --- | --- |
| compile error: `Math.sumPrecise not in IR whitelist` | 5 |
| run-time abort in a closure the same refusal made unlowerable | 1 |

What sits behind the refusal is unknown until the name is admitted; the six files use array literals, a generator,
an array with a replaced `@@iterator`, `assert.throws` and a BigInt literal (`throws-on-non-number.js`).

### Target structure

Three layers, each in the module its siblings are in:

- **Exact sum, runtime** (`src/runtime/wasmgc/values/sum-precise-bodies.ts`, new): the state of one call and three
  bodies over it: a new state, `add(state, x)`, `result(state)`. The state is one `f64` array: the count of partials,
  the overflow count, the non-finite state and the partials themselves. The sum is Shewchuk's grow-expansion with an
  overflow counter in units of 2^1024, so no intermediate overflow loses the result; the final rounding handles the
  tie at the largest finite double.
- **Reservation** (`src/backend/wasmgc/resources/native-realm-sum-precise.ts`, new, in the shape of
  `native-realm-symbols.ts`): the type and the three functions, only where the program calls the contracts; bound in
  `native-source-objects.ts`' rows; declared in `ordinary-object-callables.ts` and the manifest.
- **Algorithm, IR** (`src/ir/program/builtin-method-algorithms.ts`, next to `mathFixed` and `mathExtrema`):
  `mathSumPrecise`: `forEachIterated` (GetIterator, IteratorStepValue, IteratorClose on a throw), a TypeError for a
  value that is no Number, `add` for each, then `result`, boxed. One entry in `REALM_OBJECT_ALGORITHMS`; the name
  joins `REALM_MATH_ALGORITHMS`.
- **Front end** (`src/ir/from-ast.ts`, `lowerAmbientMathCall`): a Math method the realm answers as a function object
  and that has no numeric intrinsic is left to the call through the realm's value. Today that is the name `pow`
  spelled out; it becomes "is one of `REALM_MATH_ALGORITHMS`", which covers `pow` and `sumPrecise` with one test.

Reuse: `forEachIterated`, `typeErrorAnswer`, `realmCall`, the `REALM_OBJECT_ALGORITHMS` rung. No new iteration code.

### Correctness criteria

- Every value is checked to be a Number before anything else is done with it (no ToNumber: `valueOf` is never
  called); a non-Number is a TypeError after the iterator is closed. Values after a NaN are still read and checked.
- NaN wins; `+Infinity` and `-Infinity` together are NaN; no value, or only `-0`, is `-0`; otherwise the exactly
  rounded sum of the finite values, including sums whose partial sums overflow and sums that round to the largest
  finite double.
- `Math.sumPrecise()` and a non-iterable argument are a TypeError.
- The algorithm is checked outside the compiler first: a JavaScript transcription against an exact BigInt sum on
  1.5 million random inputs weighted to the overflow boundary (0 mismatches), then the Wasm bodies against the same
  test262 vectors.
- Not modelled: the RangeError at 2^53 values, which no program reaches.

### Quality criteria

- The exact-sum bodies know nothing of iterators or realm values; the IR algorithm knows nothing of partials.
- The front end loses a special case (`pow` by name) instead of gaining one.
- New modules have rows in `scripts/compiler-boundaries.json`.

### Tests

`tests/issue-8359-math-sum-precise.test.ts`, compiled on the Prepared path.
