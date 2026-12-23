---
id: 8109
title: "Prepared IR path: for-of and array binding patterns over program iterators and generators, with IteratorClose"
status: done
assignee: ttraenkler/claude
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8097, 7839, 7928, 7953, 8038, 8083, 7354]
depends_on: [8097]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-17 (#8109): +12 lines. lowerForOfDynamic chooses between the realm-array walk and the iteration's steps
  # (`dynamic-iteration.ts`); the binding-pattern host and the resolver interface gain the one fact that chooses. The
  # loop wiring lives in dynamic-iteration.ts; what stays is the dispatch where the for-of lowering lives.
  # 2026-12-17 (#8109, review fix): lowerCountedLoop collects its condition itself, which removes the
  # `let condValue; collectBodyInstrs(...)` copy from its three callers (for-in and both for-of shapes).
---

# #8109 — for-of and array binding patterns over program iterators on the Prepared path

## Problem

#8097 runs a program's iterator (an object with `next`/`return`, a generator object) by the protocol in the built-ins
that iterate. A for-of statement and an array binding pattern still walked only a realm array's indices: anything
else was the run-time abort `for-of over a value whose iterator the realm does not run`. They are front-end loops
whose body is source code, so they need an Iterator Record kept across steps and IteratorClose on every abrupt exit
(`break`, `return`, `continue` of an outer loop, a throw) and, for a pattern, at its end.

## Implementation Plan

Measured on main ff07cf77 (2026-12-17), census `prepared-census.mts --harness real --jobs 2`, the ES2015-edition files
of `language/statements/for-of/**` (677), every 3rd of `language/expressions/assignment/dstr/**` (113) and of
`language/statements/variable/dstr/**` (30): 150 / 820 pass. 23 end at `for-of over a value whose iterator the realm
does not run` (this slice); the larger front-end refusals are other slices: a `var` head at module level (`module-init
unit contains a nested var declaration`, 130), an assignment head (`for-of init shape unexpected`, ~190), a `var` head
in a function (34), assignment patterns (`binary operator '=' is capability-deferred`, 82), and
`%Array.prototype%[Symbol.iterator]` read as a value (15, plus the TypedArray harness's `makeIterable`).

- **The record lives in the legalization** (`src/ir/program/dynamic-iterator-record.ts`, new, `ir-program`, beside
  `dynamic-iterator-protocol.ts`). Five front-end helpers (`dynamic-for-of-helper.ts`): `IR_DYN_ITERATOR_OPEN` is
  GetIterator, its result names the iteration, whose record (family, iterator, `next`, walk index, [[Done]], last
  value) lives in slots the legalization allocates per iteration (`ObjectStaticBuilders.iterations`); `STEP` is
  IteratorStepValue (sets [[Done]] first, clears it where a value comes, so an abrupt step stays done), `VALUE` the
  value, `CLOSE` / `CLOSE_THROW` IteratorClose of a normal / throw completion where not done. The front end keeps no
  mode logic.
- **Reuse, not copies**: GetIterator and the family classification are #8097's `getIterator` / `iteratorMethodOf`
  (`dynamic-for-of.ts`), whose `Iterated` callback now also hands over the program iterator's record reads. The
  protocol step is #8097's loop condition, extracted as `iteratorStep` (`dynamic-iterator-protocol.ts`) and used by
  both `forEachIteratorValue` and the record's step. The default iterator's walk shares `iteratedLength` and
  `elementAt` with `indexedValues`. IteratorClose is one `closeIterator(…, completion)` (the throw-completion close
  gains its normal-completion sibling); the default array iterator's close is #8097's `closeDefaultIterator`.
- **Front end** (`src/ir/dynamic-iteration.ts`, new): `iterateDynamic` emits OPEN, then the steps the caller
  interleaves inside `try { … } catch (e) { CLOSE_THROW; throw e } finally { CLOSE }`. The IR `try` runs its finally
  on `br.label` and `early.return`, so `break`, `continue outer` and `return` close; a close after done does
  nothing. A for-of (`lowerForOfDynamic`) hands the iteration's step to `lowerCountedLoop` as its condition; the array pattern walker
  (`dynamic-binding-pattern.ts`) takes a `PatternSteps` pair (step, value) that is either the realm-array walk or the
  iteration's, so elements, elisions and the rest element are one walker.
- **Byte-identical where no iterator can exist**: the two shapes are chosen by one program fact,
  `iteratesByProtocol` (`dynamic-value-kinds.ts`: the program names `Symbol`, or holds generators or TypedArrays),
  which the resolver hands to the front end. Otherwise for-of and patterns emit exactly what they did.

Acceptance:

- Correctness: `tests/issue-8109-prepared-for-of-iterators.test.ts` agrees with Node: for-of and patterns over a
  program iterator and a generator object; close on `break`, `return`, `continue outer`, a throw (its error wins), a
  pattern's end; no close where `next` throws or the iteration is done; a normal close's throw and non-Object answer
  throw; a generator closed by `break` is done.
- #8097, #7839, #8083, #8038, #7953 (patterns) and #3518 tests pass; no ES5 pass lost; no pass lost on the subset.
- Byte identity: a program with for-of and array patterns over arrays and no `Symbol` compiles to the same binary.
  Programs that already ran #8097's built-in consumers are not byte-identical (extracting `iteratorStep` changes the
  order of fresh value ids); for them only verdicts are compared.
- Code quality: one record module; GetIterator, the protocol step and the close reused from #8097, not copied; one
  pattern walker for both iterations; one program fact (`iteratesByProtocol`) chooses the shape, at exactly two
  front-end dispatch sites (`lowerForOfDynamic`, `lowerDynamicBindingPattern`), with no other mode logic in the
  front end.

## Result

Census `prepared-census.mts --harness real --jobs 2`, the 820 files above, base main ff07cf77 vs this branch
(2026-12-17; one `child exited` row of the loaded branch run, rerun alone: pass):

| subset | files | base | branch |
| --- | ---: | ---: | ---: |
| `language/statements/for-of/**` (ES2015 edition) | 677 | 128 | 146 |
| `language/expressions/assignment/dstr/**` (every 3rd) | 113 | 0 | 0 |
| `language/statements/variable/dstr/**` (every 3rd) | 30 | 22 | 27 |
| **total** | **820** | **150** | **173** (+23, 0 lost) |

### After the adversarial review (branch merged with main dcec14cf, 2026-12-17)

The review found a wrong answer: an array-pattern leaf whose only use lies past the pattern (`const [a, b, c] = o;
return [a, b, c].join()` gave `3,3,3` in a protocol-mode program). The leaf's value is defined inside the iteration's
`try` body and used at the block's top level; the backend's emission schedule orders only a block's top-level
instructions, so it emitted the value's slot read lazily at the `return`, out of the `try` and past the later steps
that overwrite the value slot. This is a general motion bug of the IR backend, fixed there rather than worked around
in the walker: `placeNestedValues` (`src/ir/analysis/nested-stackification.ts`) now holds both rules for a value a
nested buffer defines: a pure single-use one stays a stack tree (the rule moved there from `lower-generic.ts`), and a
non-pure one used at its block's top level is materialized where it is defined. Over the 300-file quarter of the
ES5 sample, compiled on the Prepared path and the ordinary pipeline, the new rule fires in no program; it fires on
the review's repros. Tests pin leaves used only past the pattern (`return a`, `return [a, b]`, a parameter pattern)
over arrays in each kind of protocol-mode program and over a program iterator and a generator.

Re-measured on the merged branch against main dcec14cf (census `--harness real --jobs 2`, 2026-12-17):

| subset | files | base | branch |
| --- | ---: | ---: | ---: |
| `language/statements/for-of/**` (ES2015 edition) | 677 | 128 | 146 |
| `language/statements/variable/dstr/**` (every 3rd) | 30 | 22 | 27 |
| **total** | **707** | **150** | **173** (+23, 0 lost) |

ES5 guard: the full 1,200-file sample `/home/user/lanes/s5.txt` (`--jobs 3 --timeout-s 240`) on the merged branch
against `s5-main.fixed.jsonl` (main a68dffe5): 978 → 988 pass, 0 pass → not-pass, no `child exited` rows.

All 23 `for-of over a value whose iterator the realm does not run` rows now pass (`*-ary-init-iter-close`,
`*-iter-no-close`, `*-iter-get-err`, `*-iter-step-err`, `*-iter-val-err`, elisions and rest over a program iterator).
The assignment-pattern subset is unchanged: assignment patterns are refused earlier (`binary operator '=' is
capability-deferred`), a later slice.

ES5 guard: an ES5 program reaches the change only through a for-of, an array pattern or a built-in that iterates
(Array.from, Map, Set, the Promise combinators, AggregateError). The 31 files of the 1,200-file sample
`/home/user/lanes/s5.txt` whose source or harness includes spell one (or `Symbol`, a generator) were run on base and
branch: 19 → 19 pass, 0 pass → not-pass; against main a68dffe5's `s5-main.fixed.jsonl`: 18 → 18 on the 31 rows it
holds. 25 other files sampled at random from the 1,200 compile to byte-identical binaries on base and branch, as does
a probe with for-of and array, rest and nested patterns over arrays and no `Symbol`. The full 1,200-file census was
not rerun (the shared box ran at load 15–22).

`built-ins/TypedArray/prototype/**` (every 4th, 162 files): one file (`sort/stability.js`) uses a for-of, a pattern or
an iterating built-in in its source; its harness includes none. It is in the ES5-guard run above (unchanged); the
other 161 run no changed code. Their `the realm does not hold %Array.prototype%[Symbol.iterator]` rows are the
harness's `makeIterable`, which reads an array's @@iterator as a value: the realm holds no %ArrayIteratorPrototype%,
the next slice below.

Still refused, by name:
- `[][Symbol.iterator]` / `values()` / `keys()` / `entries()` as values (`the realm does not hold
  %Array.prototype%[Symbol.iterator]`): needs a realm array iterator object, 15 subset rows plus the TypedArray harness.
- A `var` head (`for-of over a dynamic value with a var head`, 34; at module level `module-init unit contains a nested
  var declaration`, 130), an assignment head (`for-of init shape unexpected`, ~190) and assignment patterns (82): the
  front end's for-of head and destructuring assignment, each its own slice; the iteration (`iterateDynamic`) is ready
  for them.
- A number or Boolean iterated (`for-of over a number`): GetIterator's TypeError where its wrapper's chain has no
  @@iterator is not raised (unchanged).

Found on the way, unchanged and outside this slice: an array pattern or for-of over a statically typed local object
literal (`var o = {}; o[Symbol.iterator] = …; var [a] = o;`) traps with a bare `unreachable` (array pattern) or fails
emission with `callable __iterator (runtime) was not reserved` (for-of), on main and this branch alike; the typed
(non-dynamic) lowering takes them. The object-literal iterator with `this.i` in `Array.from` named in #8097's notes
passes on main and here in a plain program; it was not reproduced.

Tests: `tests/issue-8109-prepared-for-of-iterators.test.ts` (new). #7839: a TypedArray now iterates (its abort case
became an agreement case), and an array whose own @@iterator returns `[][Symbol.iterator]()` now runs that method and
stops at the unheld `%Array.prototype%[Symbol.iterator]`.
