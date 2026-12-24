---
id: 8972
title: "Three ever-green test262 tests lost: instanceof beside a property copy, await as a label in a module"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: test262-conformance
related: [8864, 8547, 8586, 8589, 8722]
---

# #8972: three ever-green test262 tests lost

## Problem

The first run of the protected lane (#8864, run 51543089767, main abbc5638d1) reports them among 22 lost tests:

- `language/expressions/assignment/dstr/obj-rest-symbol-val.js` and `language/statements/for-of/dstr/obj-rest-symbol-val.js`
  stop at `call through a value of a built-in the realm cannot call`. Lost with PR 8610 (#8547), 2026-12-22.
- `language/statements/labeled/value-await-module.js` compiles instead of being a SyntaxError. Lost with PR 8771 (#8722).

## Cause

- An object rest, a spread, `Object.assign` or a keyed Promise combinator lists every own key of a value the source does
  not name. Since #8547 the realm then holds complete rows, Function.prototype's with its `@@hasInstance`.
  `v instanceof C` in a program with symbols finds that function, takes it for a method of the program and calls it. The
  built-in caller has no body for it. #8586 lists this as a known limit.
- With the Module goal TypeScript parses `await: 1` as an `await` without its operand and reports TS1109, which the
  compiler tolerates.

## Implementation Plan

- `ProgramObjects.queriesOwnKeys` (`source-plain-objects.ts`): the program lists every own key or copies properties. It
  reuses `copiesDataProperties`, the held `Object` statics and the held keyed combinators.
- `ordinaryHasInstanceTest` (`dynamic-function-operations.ts`) tests for the realm's own method there too, as it does
  where the source reads `Symbol.hasInstance`.
- `programObjects` stays within its size budget: two of its inline tests (`namesSymbolValue`, `namesStringMethod`) become
  functions.
- `required-syntax.ts`: the rule for a unary operator without its operand covers `await`; its repeated type guards go.

## Result

- `tests/issue-8972-lost-label-and-symbol-rest.test.ts`: six of its eight rows are red without the change. The two green ones are a
  label in a script and `Promise.allKeyed` called by its name.
- 209 test262 files on the IR path (object rest, `hasInstance`, `Object.assign`, `instanceof`, labels, top-level await):
  196 pass before, 199 after. Only the three files above change.
- The output of the programs of `scripts/prepared-byte-identity.mts` is unchanged.

## Limits

- `Object.getOwnPropertyNames(Function.prototype)` beside a Symbol completes the row without `queriesOwnKeys`, so
  `instanceof` still stops there, as before. The call itself already stops by name when it runs.
