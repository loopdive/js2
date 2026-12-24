---
id: 8903
title: "IR: the built-in methods the realm knows by name but cannot call get their algorithm"
status: in-progress
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: built-ins
es_edition: multi
goal: ir-full-coverage
related: [7354, 8588, 8766, 8775]
assignee: "ttraenkler/claude-receivers"
origin: "Project lead, 2026-12-24: migrate what the old direct code generator can do to the IR"
loc-budget-allow:
  # 2026-12-24 (#8903): table rows only. The realm's one catalog names the new native methods, `@@toPrimitive` owners
  # and `__proto__` accessors; the runtime resource table gets one row per new callable. The bodies are own modules.
  - src/runtime/contracts/native-realm-catalog.ts
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8903 — Built-in methods without an algorithm

## Problem

On the IR path a call of a built-in ends in one of two ways: its algorithm runs (a "rung" that recognises the callee, or a
realm function), or the program stops with "call through a value of a built-in the realm cannot call". 199 test262 files
that the ordinary pipeline passes fail at such a stop.

Measured 2026-12-24 on 93444e9a1 (`TEST262_COMPILER_PATH=ir`, standalone; reasons from
`scripts/ir-census/prepared-census.mts`): all 199 fail. By cause:

| Cause | Files |
|---|---|
| A. `String.prototype` methods without an algorithm: `at`, `codePointAt`, `padStart`, `padEnd`, `normalize`, `localeCompare`, `isWellFormed`, `toWellFormed` | 53 |
| B. `RegExp.escape` missing (an uncaught TypeError, i.e. a wrong answer) | 20 |
| C. `Date.prototype[Symbol.toPrimitive]` and `Symbol.prototype[Symbol.toPrimitive]` | 23 |
| D. `Date.prototype` `toJSON`, `toUTCString`, `toDateString`, `toTimeString` | 18 |
| E. `match` / `search` where the program may override `Symbol.match` / `Symbol.search` | 17 |
| F. Array methods on String objects, whose index keys the realm does not store | 17 |
| G. `Object.prototype.__proto__` as accessor | 13 |
| H. match indices (flag `d`) | 12 |
| I. property key from an object that converts to a Symbol (6), `new` with a function as `prototype` (5), Proxy callees, singletons | 26 |

## Implementation Plan

A to D are one mechanism: a catalog member that is `unavailable` becomes `native` and gets its algorithm next to its
siblings. E to I are other mechanisms and stay refusals here.

| Part | Where | Reuses | Old code it is taken from |
|---|---|---|---|
| A rows | `string-method-algorithms.ts` (`METHODS`) | the row table, `positions`, `argumentString` | `src/stdlib/strings.ts` |
| `at`, `codePointAt` | new `src/ir/program/string-code-points.ts` | `codeUnitAt`, the surrogate ranges of `codePointWidth` | `src/codegen/string-ops.ts` |
| `padStart`, `padEnd` | new `src/ir/program/dynamic-string-pad.ts` | `js.object.string-repeat`, `-substring`, the length limit of `repeat` | `src/stdlib/strings.ts` |
| `isWellFormed`, `toWellFormed`, `RegExp.escape` | new `src/runtime/wasmgc/values/` body over `stringScan` | the scan of `escape` | `src/codegen/wellformed-native.ts`, `emitStrRegexEscapeHelper` |
| Date texts | a mode operand for the existing `buildDateToString` | the whole body | already shared |
| `toJSON` | `dynamic-date.ts` | ToPrimitive, the method call | `src/codegen/date-*` |
| `@@toPrimitive` | the catalog's "value under a well-known symbol" rows | `ordinaryToPrimitive`, `thisFamilyValue` | none |

What is not supported is refused by name: `normalize` of a string that may change under the asked form (the Unicode
tables are not on the IR path).

**Acceptance.** The files of A to D pass; the guard list keeps passing; a program that names none of the methods keeps its
bytes. Quality: no second copy of a scan, a surrogate test or a length limit; new modules have one concern each.
