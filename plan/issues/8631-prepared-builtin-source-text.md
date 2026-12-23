---
id: 8631
title: "Prepared IR path: the source text of a built-in function"
status: done
assignee: ttraenkler/session-m
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: function-prototype-tostring
goal: ir-full-coverage
sprint: current
related: [7354, 7777, 8327]
---

# #8631 — ToString and `+` of a built-in function

## Problem

`Error + " "` ends at the run-time abort "+ of a function: its source text, which the closure does not carry" on the
standalone Prepared path. For a source function that is right: its text is lost. A built-in function has no source
text; §20.2.3.5 step 3 lets the implementation choose a NativeFunction text for it.

Three ES2026 files (`Map` and `WeakMap`, `prototype/getOrInsertComputed`) pass the constructor `Error` as the message
of `assert.throws`, which appends a space to it.

## Implementation Plan

- `sourceText` in `conversionBuilders` (`src/ir/program/dynamic-value-chains.ts`) asks the realm whether the function
  is a source closure (`js.object.has-source-closure-layout`, which exists) and answers the NativeFunction text where
  it is not.
- A function's `toString` is looked up on its whole chain up to Function.prototype (`keyPathReaches`), not only on the
  function and Function.prototype: with an answer behind it instead of an abort, a `toString` inherited from another
  constructor (`TypeError` from `Error`) or written on a Function.prototype the source does not name must be found.
- The text is the one legacy answers, `function () { [native code] }`. Its four copies (three in `src/codegen/`, one in
  `src/runtime/`) become one constant in `src/shared/contracts/native-function-source.ts`.
- A program that may delete a property, by `delete` or by Reflect, keeps the abort: the realm lacks
  Function.prototype's `toString`, so it cannot tell a deleted one from the original.

**Not here:** the text of a source function (#8327, PR 8394, which edits the same arm; its "no text recorded" case is
the place for this question then); `f.toString()` as a call; and constructors whose own properties the realm does not
fully model (`Map`, `Object`, `Array`, …): they keep aborting, by name where the program can write Object.prototype.

### Acceptance criteria

1. The programs in `tests/issue-8631-prepared-builtin-source-text.test.ts` answer as node does, but for the name in
   the text.
2. A source function still aborts by the same reason.
3. One constant holds the NativeFunction text.

## Result (2026-12-22)

Base main `70086d3158`; the base run of the three test262 files is from main `94e3b03b71`.

- The three `getOrInsertComputed` files fail on the base at this abort and pass with the change
  (`scripts/ir-census/prepared-census.mts --harness real`).
- Neighbouring tests (`issue-7354-{f1,f2,str2,o2}*`, 7557, 7671, 7574, 7777, 3540, 4265): four rows of
  `issue-7574-object-value` expected the abort this change replaces and now assert the text. Four more rows of that file
  failed on main already: main answers three of the programs as node does, and aborts the fourth at run time instead of
  refusing it; they now say so. The three failures in 7354-o2b and 7557 are on main too and are not touched.
- Programs that hold function values and convert a value to a string grow by about 250 bytes (16 programs compared: 7
  unchanged, 9 larger). The ordinary standalone and WASI compiles of 11 programs are byte-identical.
