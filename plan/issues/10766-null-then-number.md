---
id: 10766
title: "A variable that starts as null and later holds a number, in a program whose analysis gives up"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
related: [10694, 9382, 8391, 7687]
---

# `let p = null; p = 0` without types

## Problem

webpack checks its options with functions that ajv has generated. They hold `let p = null; if (valid) p = 0;`. In the
whole of webpack 5.109.2, compiled with `prefer: "quick-build"`, `webpack.validate({ entry: "./index.js" })` stopped on
2026-12-31 with `assignment to "p" (dynamic<tag:0>) got dynamic<tag:3>`.

The object flow gives up after 20,000 calls there (2,000,000 without that preference), and the checker then has no type
for any value, not even for `null`. `slotlessInitializer` asks the checker, so the local was not widened, and its slot
held only `null`. The same happened after `undefined`; a text or one of two functions first was refused too. With all
passes webpack is analysed to its end and the check works; any larger program would hit this without the preference.

## Implementation Plan

- `boxedForOtherStores` in `src/ir/from-ast.ts` already makes up for missing types by the type of the lowered first
  value (#9382, #10694). `loweredJsType` beside `irOperandFamily` named scalars and objects; it now also names
  texts, functions and every known tag of a dynamic value, with the table that exists (`JS_TAG_DOMAIN.classOf`).
- `storesOther` in `src/ir/dynamic/source-dynamic-locals.ts` applies the rule of `slotlessInitializer` to it: a local
  created with a text, `undefined` or `null` and stored into again lives in the carrier.
- `tests/issue-10694-untyped-literals.test.ts`, which lets the analysis give up, gets the forms of this issue.

## Acceptance criteria

- The test passes on both backends.
- The byte comparison of 805 programs shows no change.
- Quality: no second mechanism beside `boxedForOtherStores`, no second table of tags.

## Result

Of the 11 new forms on two backends, 4 (8 tests) failed before: a number after `null`, `undefined`, a text, or one of two
functions, which #10694 had left open. All 30 tests pass now. The 805 programs keep their bytes. webpack's own
`schemas/WebpackOptions.check.js`, compiled alone with `prefer: "quick-build"`, now accepts `{ entry: "./index.js" }`;
before, it stopped with the error above. A review with fresh context compared about 110 further programs with Node, the
analysis forced to give up: all agree, 19 of them trapped before.

The change adds 9 code lines to the middle layer. `isModuleScoped` in `src/ir/modules/heterogeneous-module-bindings.ts`,
beside `storeRetypes`, listed ten kinds of nodes; it asks TypeScript's own predicates now, which takes out more.
