---
id: 8097
title: "Prepared IR path: the iterator protocol for program iterators in Array.from, Map, Set, TypedArray constructors and the Promise combinators"
status: done
assignee: ttraenkler/claude
created: 2026-12-16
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
related: [8083, 8091, 8038, 7933, 7978, 7839, 7928, 7354]
depends_on: [8083, 8038]
---

# #8097 — the iterator protocol for program iterators on the Prepared path

## Problem

On the Prepared whole-program path every built-in that iterates walked only the default array (or TypedArray)
iterator's indices. Any other iterable was a run-time abort: `Array.from: an iterable object the realm does not
iterate`, `a TypedArray: …`, and the Map and Set constructors' `for-of over a value whose iterator the realm does not
run`. A generator object (#8038) was `an object whose @@iterator the realm does not know`, because its chain passes
the identity-only %GeneratorPrototype%. test262's iterator tests pass a program iterator (an object literal with
`next` and `return`) or a generator object.

## Implementation Plan

Measured on main 44b62993 (2026-12-16), census `prepared-census.mts --harness real`, 490 ES2015 files:
`language/statements/for-of/**` (every 2nd, 339), `built-ins/Array/from/**` (29),
`built-ins/TypedArrayConstructors/ctors/object-arg/**` (28), `built-ins/{Map,Set}/**` files that mention an
iterator (54), `language/expressions/assignment/dstr/array-elem-iter*` (11) and every 25th other ES2015 `dstr/ary-*`
/ `dstr/array-*` file (29). Base: 119 / 490 pass. Runs that end at this slice's aborts (`Array.from: an iterable object the realm does not
iterate`, `a TypedArray: …`, the Map/Set constructors' `for-of …` and `… an object whose @@iterator the realm does not
know` for a generator): 21 of the built-in files (Array.from 11, TypedArray 2, Map/Set 8, the harness passing a
program iterator); for-of statements and array patterns, which this slice does not take, 22.

- **One protocol module** (`src/ir/program/dynamic-iterator-protocol.ts`, new, `ir-program` layer, beside
  `dynamic-for-of.ts`): GetIteratorFromMethod (`iteratorFromMethod`: Call, the result must be an Object, `next` read
  once), the record of an iterator that is its own (`selfIterator`), the IteratorStepValue loop
  (`forEachIteratorValue`: `next` called, its answer must be an Object, ToBoolean of `done`, Get `value`), and
  IfAbruptCloseIterator around the consumer's step: IteratorClose of a throw completion (`return` read and called
  where present, the original error wins) for a program iterator, and the default array iterator's close
  (`closingDefaultIterator`, moved here from `dynamic-array-from.ts`, where it was Array.from's alone).
- **One classification** (`iteratorMethodOf`, `dynamic-for-of.ts`): it now hands its consumer a `ValueLoop`
  (`step` of each value) instead of a length reader: the default iterator's walk over indices (`indexedValues`, the
  length read on every step, the step closed by `closingDefaultIterator`) or the protocol. A method that is neither
  `undefined` nor `null` is called instead of aborting; a generator object (brand, then a walk that reaches
  %GeneratorPrototype%) is its own iterator. The two brand tests (TypedArray, generator) are one parameterised arm.
- **One GetIterator** (`getIterator`, `dynamic-for-of.ts`): the kind dispatch `defaultIteratedArray` had (TypeError
  for `undefined`, `null`, an object without @@iterator; a primitive is the named abort) is shared by
  `defaultIteratedArray` (the front end's for-of and array patterns, unchanged: any iterator but an Array's aborts)
  and the new `forEachIterated` (a built-in that iterates and has no array-like fallback).
- **Consumers, each losing its own loop**: Array.from (`fromIterated` takes the `ValueLoop` and keeps a count; the
  result is constructed before @@iterator is called, as §23.1.2.1 orders it; `closingIterator` removed), the TypedArray
  constructor (`listOf` lists the `ValueLoop`'s values: IterableToList), the Map and Set constructors (`addEntries`
  asks `forEachIterated`; its private index loop is removed).
- **The Promise combinators** (`dynamic-promise-statics.ts`, merged from #8091 meanwhile, whose `forEachIterated`
  walked an Array alone): they ask this `forEachIterated`, inside their IfAbruptRejectPromise `try`. A step's throw
  closes the iterator first (IteratorClose where [[Done]] is false), a throw of `next` or of its answer does not.
  The step is told the count of values before it (`ValueStep`'s `index`), which `all`/`allSettled` index their
  element records by, as Array.from and the TypedArray list do: one counter, in the loop, for every consumer.

Next slice (measured above, not in this one): the for-of statement and array binding/assignment patterns over a
program iterator. They are front-end loops (`lowerForOfDynamic`, `dynamic-binding-pattern.ts`) whose body is source
code, so they need an iterator record value across steps and IteratorClose on `break`, `return` and a throw (an IR
`try`/`finally`); they keep `defaultIteratedArray`'s named abort. In the base run above 22 of the 379 for-of and
dstr files end there; most for-of files fail earlier in the front end (`for-of init shape unexpected`: assignment
heads, 45; `var` heads and module-init `var`, 79).

Acceptance:

- Correctness: `tests/issue-8097-prepared-iterator-protocol.test.ts` agrees with Node on Array.from, Map, Set and a
  TypedArray over a program iterator (call order: @@iterator, `next` read once, construct before @@iterator), on
  generator objects, on the TypeErrors (non-Object iterator, non-Object result), ToBoolean of `done`, and on a
  throwing step closing the iterator with the original error winning over a throwing `return`.
- #7839, #8083, #7933, #7978, #8038 and #3518 native realm requirement tests pass (#7839/#8083/#7978 abort reasons
  updated where the abort moved to the real cause).
- No ES5 pass lost on the 1,200-file sample (`/home/user/lanes/s5.txt` vs main's census); no pass lost on the subset.
- Code quality: one protocol module; one GetIterator dispatch and one @@iterator classification for every consumer;
  the per-consumer array loops (Map/Set's, the TypedArray's `listOf` length walk, Array.from's index loop) and
  Array.from's private close are removed, not duplicated.

## Result

Census `prepared-census.mts --harness real --jobs 2`, the 490 files above, base main 44b62993 vs this branch
(2026-12-16; four `child exited` rows of the branch run, a loaded box, rerun alone: all pass):

| subset | files | base | branch |
| --- | ---: | ---: | ---: |
| `language/statements/for-of/**` (every 2nd) | 339 | 69 | 69 |
| `built-ins/Array/from/**` | 29 | 7 | 16 |
| `built-ins/TypedArrayConstructors/ctors/object-arg/**` | 28 | 11 | 13 |
| `built-ins/{Map,Set}/**` (iterable files) | 54 | 22 | 32 |
| `assignment/dstr/array-elem-iter*` | 11 | 0 | 0 |
| other `dstr/ary-*` / `array-*` (every 25th) | 29 | 10 | 10 |
| **total** | **490** | **119** | **140** (+21, 0 lost) |

ES5 guard: the 1,200-file sample `/home/user/lanes/s5.txt` on this branch against main a68dffe5's census
(`s5-main.fixed.jsonl`): 978 → 988 pass, 0 pass → not-pass (one `child exited` row of the loaded box, rerun alone:
pass). The 10 gains are not attributed to this slice: main moved from a68dffe5 to 44b62993 between the two runs.

After merging main b27c8a29 (#8091's Promise statics): census of `built-ins/Promise/{all,race,allSettled}/**`
(296 files, `--harness real`, 2026-12-17), base main b27c8a29 vs this branch: **174 → 201 pass, 0 lost** (+27:
the `*-error-close`, `*-no-close`, `iter-*-reject` files and S25.4.4.1_A5.1_T1, S25.4.4.3_A4.1_T1/T2, which pass a
program iterator). The ES5 guard is not rerun: the review fixes and the merge change only the iterating built-ins
(Array.from, Map, Set, TypedArray constructors, Promise combinators), none of which an ES5 program reaches.

The default array iterator's close reads %Object.prototype% only where the program holds the Object family (it can
obtain the root, so a `return` there can exist). Reading it otherwise made the realm hold Object.prototype's
`valueOf`, which the built-in caller then could not call: a Promise's ToPrimitive aborted in #8091's own test once
`Promise.all` was held as a value next to an array (on main the same abort follows from Array.from).

Still refused, by name: for-of and array patterns over anything but an Array (`for-of over a value whose iterator the
realm does not run`, the next slice); a String's, Map's, Set's iterator (`the realm does not hold
%Map.prototype%[Symbol.iterator]`, and siblings: the realm holds no built-in iterator object); a `return` the default
array iterator inherits (`… closing an iterator whose \`return\` the program defined`).

Tests: `tests/issue-8097-prepared-iterator-protocol.test.ts` (new; the Promise combinators over a program iterator,
the close on a throwing step before the rejection); #8091's String abort now names its cause (`Promise.all over a
string`); #7839, #8083, #7978 abort reasons follow the
abort to its real cause (an object's own @@iterator now runs, and stops at `[][Symbol.iterator]`, which the realm
does not hold, or at the for-of front end).
