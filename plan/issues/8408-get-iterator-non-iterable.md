---
id: 8408
title: "GetIterator of a value that is not iterable throws a TypeError on the Prepared path"
status: blocked
blocked_by: "PR 8384 (issue 8316, not on main yet)"
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8129, 8083]
assignee: "ttraenkler/sendev-builtins"
---

# GetIterator of a value that is not iterable

`for (v of 1)`, `Math.sumPrecise(1, 2)`, `new Map(1)`, `[...1]` and `Promise.all(1)` must throw a TypeError in the
program. On main the shared iteration stops at the run-time abort for a Number, Boolean, Symbol or BigInt
(`byIterableKind`, `src/ir/program/dynamic-for-of.ts`: "any other primitive … is the run-time abort").

## Blocked: the change is in the open PR 8384 (#8316)

Session B's PR 8384 (head `f8d5c1ba52`, spread arguments through the iterator protocol) makes this change in the same
function: `getIterator` passes `requireIterator`, a primitive reads `@@iterator` through its wrapper prototype
(`primitiveBase`), a missing one is the "not iterable" TypeError, and one the program put there is run by the
protocol. Every GetIterator user goes through `getIterator` (`dynamic-for-of.ts` for for-of and `forEachIterated`,
`dynamic-iterator-record.ts`), so all of them get it. A second implementation here would be the same lines and
conflict. Nothing is built on this branch until 8384 is on main; what is shared with PR 8339 (array literal spreads)
is nothing: it does not touch the iteration.

## Implementation Plan

None yet. After 8384 lands: repeat the measurement below on main, then decide from the leftovers whether a PR is
worth it. Code-quality criterion for any follow-up: the answer stays in `byIterableKind` / the front end's one
GetIterator seam, with no per-caller copy.

## Measurement (2026-12-22)

Standalone, `TEST262_COMPILER_PATH=ir`, `POOL=1`, CI settings.

**Candidates.** No IR-path result set for all editions exists on the box, and the runner does not record which abort
site a trap came from, so the files were found by pattern: literal non-iterables (`1`, `true`, `null`, `undefined`,
`Symbol()`, `{}` …) in for-of heads, spreads, `new Map/Set/WeakMap/WeakSet(…)`, `Promise.all/race/any/allSettled(…)`,
array patterns, `Array.from` / `Iterator.from/concat/zip`, plus every file whose text says "not iterable". 110 files;
99 ran (11 under `staging/sm` are not selected by the runner's settings). This is a lower bound, not the corpus.

| | main `14342e0bf5` (run `ni-base`) | PR 8384 head `f8d5c1ba52` (run `ni-8384`) |
| --- | --- | --- |
| pass | 30 | 47 |
| trap at an abort site (`__js_value_unsupported_at`) | 18 | 1 |
| compile error | 42 | 42 |
| other | 9 | 9 |

- 17 files go from the abort to pass with 8384, none goes from pass to not pass: `Promise/race` 5, `Promise/all` 4,
  `Promise/any` 4, `Promise/allSettled` 4.
- The one abort left is `Iterator/prototype/flatMap/flattens-iterator.js`, a different abort (an Iterator helper the
  realm does not answer).
- 8384's head is based on main `0e4c7c7c2a`, older than the base run's main, so the two columns differ by more than
  this one change; the 17 files are the ones that trapped at an abort site before.

**Direct probes on 8384's head** (one program each, the answer read in the program):

| Program | Answer |
| --- | --- |
| `new Map(1)`, `new Set(true)`, `new WeakMap(1)` | TypeError, correct |
| `Promise.all(1)` | rejects, correct |
| `for (v of o)` with `o` an object without `@@iterator` (a global) | TypeError, correct |
| `for (v of "ab")` | iterates, correct |
| `for (v of 1)`, `for (v of x)` with `var x = 1`, `for (v of true)` | trap: the function is an abort body, "for-of over f64 with a var head" |
| `for (v of null)`, `for (v of undefined)` | trap: abort body, "for-of over externref with a var head" |
| `for (v of function () {})` | trap: abort body, "for-of over closure()->dynamic with a var head" |
| `[...1]` | trap: abort body, "array literal with a spread element …" |
| `f(...1)` | trap: abort body, "dynamic-length spread args not in slice …" |
| `var [a] = 1` | trap: abort body, "array destructuring source is not a …" |
| `Number.prototype[Symbol.iterator] = …; for (v of 5)` | compile error: "for-of over f64 with a var head" |
| `Array.from(1)` | trap at an abort site (kept on purpose by 8384: Array.from needs ToObject for the array-like path) |

## Leftovers after 8384, with file counts in the candidate list

| Leftover | Where | Files in the 99 |
| --- | --- | --- |
| The front end refuses GetIterator of an operand whose static type is not dynamic (a Number, `null`, a function value): for-of, spread, array pattern | `src/ir/from-ast.ts`, before the shared iteration is reached | 0 with these refusal texts; 3 files stop at the related "for-of init shape unexpected" (`language/statements/for-of/head-expr-primitive-iterator-method.js` and two more) |
| `Array.from` of a primitive | `dynamic-array-from.ts` | 0 |
| A String in a program that does not hold the String iterator family | `byIterableKind` | 0 |

So in this list nothing is left for the shared iteration once 8384 is merged; the front-end refusals show only in
hand-written programs. `Math/sumPrecise/takes-iterable.js` (#8359) is expected to pass with 8384: `Math.sumPrecise(1,
2)` reaches `forEachIterated` with a dynamic operand. Not measured, because #8359 and 8384 are not on one tree yet.
