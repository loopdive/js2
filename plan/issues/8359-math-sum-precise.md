---
id: 8359
title: "Math.sumPrecise on the Prepared path"
status: done
completed: 2026-12-22
created: 2026-12-21
updated: 2026-12-22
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
  bodies over it: a new state, `add(state, x)`, `result(state)`. The state is a box around one `f64` array: the count
  of partials, the overflow count, the non-finite state and the partials themselves; `add` replaces a full array by
  one twice as long. The sum is Shewchuk's grow-expansion with an
  overflow counter in units of 2^1024, so no intermediate overflow loses the result; the final rounding handles the
  tie at the largest finite double.
- **Reservation** (`src/backend/wasmgc/resources/native-realm-sum-precise.ts`, new, in the shape of
  `native-realm-symbols.ts`): the type and the three functions, only where the program calls the contracts; bound in
  `native-source-objects.ts`' rows; declared in `ordinary-object-callables.ts` and the manifest.
- **Algorithm, IR** (`src/ir/program/builtin-method-algorithms.ts`, next to `mathFixed` and `mathExtrema`):
  `mathSumPrecise`: `forEachIterated` (GetIterator, IteratorStepValue, IteratorClose on a throw), a TypeError for a
  value that is no Number, `add` for each, then `result`, boxed. One entry in `REALM_OBJECT_ALGORITHMS`. The name
  does not join `REALM_MATH_ALGORITHMS`: that list is also an early block of the selector table and the Math
  family's base, so every program that holds Math would hold the function. The catalog marks it native next to that
  list, and the program holds it where it reads it.
- **Front end** (`src/ir/from-ast.ts`, `lowerAmbientMathCall`): a Math method the realm answers as a function object
  and that has no numeric intrinsic is left to the call through the realm's value. Today that is the name `pow`
  spelled out; it becomes one predicate beside the Math names (`realmAnswersMathCall`,
  `src/shared/contracts/math-methods.ts`), which covers `pow` and `sumPrecise` with one test.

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
- No bound is assumed on the number of partials.
- Not modelled: the RangeError at 2^53 values, which no program reaches.

### Quality criteria

- The exact-sum bodies know nothing of iterators or realm values; the IR algorithm knows nothing of partials.
- The front end loses a special case (`pow` by name) instead of gaining one.
- New modules have rows in `scripts/compiler-boundaries.json`.

### Tests

`tests/issue-8359-math-sum-precise.test.ts`, compiled on the Prepared path.

## Result

Measured 2026-12-22, standalone, `TEST262_COMPILER_PATH=ir`, `POOL=1`, CI settings, the 10 files of
`test/built-ins/Math/sumPrecise`:

| Run | Sources | Pass |
| --- | --- | --- |
| `sum-base` | main `14342e0bf5` | 4 / 10 |
| `sum-final` | this branch merged with main `14342e0bf5` | 8 / 10 |

No file goes from pass to not pass. The four new passes are `sum.js`, `sum-is-NaN.js`, `sum-is-infinite.js` and
`sum-is-minus-zero.js`.

What still fails, and who has it:

- `throws-on-non-number.js`: a BigInt literal (`[0n]`), refused by the front end. Session C's open PR 8397.
- `takes-iterable.js`: `Math.sumPrecise(1, 2)`. GetIterator of a Number is the run-time abort of the shared
  iteration (`byIterableKind`, `dynamic-for-of.ts`), where the specification asks for a TypeError; `for (v of 1)`
  stops the same way. The rest of the file (an array, a generator, an array with a replaced `@@iterator`, no
  argument, `{}`) answers correctly when that one assertion is taken out of a copy. Owner: #8408, which waits for the
  open PR 8384: that PR makes the change in the shared iteration.
- Outside test262, found by the review: `Math.sumPrecise("12")` is the run-time abort "over a string" in a program
  that does not hold the String iterator family, where the specification throws a TypeError at the first value,
  "1". The same shared iteration (`byIterableKind`), the same owner.

Size (same date, programs compiled on the Prepared path with both source trees):

- Four programs that use Math, generators, `for-of` and a Set but do not read `Math.sumPrecise` are byte-identical
  (same SHA-1), one of them with an object key spelled `sumPrecise`.
- A program that reads or names the function grows. `typeof Math.sumPrecise` alone: 32,124 -> 39,289 bytes;
  `"sumPrecise" in Math` with `hasOwnProperty`: 36,328 -> 42,801 bytes (the review's measurement). Before, the
  function was a catalog row without an algorithm; now such a program holds the iteration and the three bodies.
- The ordinary pipeline (`--target` default, standalone and wasi; three programs, one calling `Math.sumPrecise`):
  byte-identical.

Found while finishing, and fixed before the first push: the first layout was a fixed array of 45 partials, on the
belief that partials are at least 53 binary places apart. They are not: values whose exponents rise by two keep one
partial each (1,019 values, 1,019 partials, measured with the JavaScript transcription), which would have trapped.
The state is now a box whose array doubles when full, and the test sums two such ladders. The ladder test was not
run against the fixed layout.

Follow-up, for whichever of this PR and PR 8413 lands second: `sum-precise-bodies.ts` and
`realm-uint8-array-alphabets.ts` each spell out small emit idioms (a local's increment, an `i32` local definition).
They move to `emit-idioms.ts` once both are on main. Not done here, so the two PRs do not conflict.

Tests: `tests/issue-8359-math-sum-precise.test.ts` (2 programs, 162 sums against an exact BigInt sum), and the
pinned list in `tests/issue-3518-native-realm-requirements.test.ts` (the new row, and the four rows main lacks,
with the same lines as PR 8399 and PR 8409 so they merge as one edit).
