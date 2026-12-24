---
id: 8903
title: "IR: the built-in methods the realm knows by name but cannot call get their algorithm"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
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
related: [7354, 8588, 8766, 8775, 8847, 8859, 8884]
assignee: "ttraenkler/claude-receivers"
origin: "Project lead, 2026-12-24: migrate what the old direct code generator can do to the IR"
loc-budget-allow:
  # 2026-12-24 (#8903): table rows only. The realm's one catalog names the new native methods, `@@toPrimitive` owner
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
siblings. E to H follow once those stand, each by removing a stop, not by adding a path: E calls the replaced method, F
drops the String special case because the realm's indexed reads serve String objects, G gives the accessor's two
functions a rung. I stays refused here.

Main gained parts of this while the lane was open, and main's version is the one that stays: `RegExp.escape` and the
match indices (B, H: #8847), `codePointAt` (#8859), the texts of `toString` and `toISOString` (#8884).
`Symbol.prototype[@@toPrimitive]` (part of C) is #8994's.

| Part | Where | Reuses | Old code it is taken from |
|---|---|---|---|
| A rows | `string-method-algorithms.ts` (`METHODS`) | the row table, `positions`, `argumentString` | `src/stdlib/strings.ts` |
| `at` | `src/ir/program/dynamic-string-code-point.ts` | the position step of `codePointAt` (#8859) | `src/codegen/string-ops.ts` |
| `padStart`, `padEnd` | new `src/ir/program/dynamic-string-pad.ts` | `js.object.string-repeat`, `-substring`, the length limit of `repeat` | `src/stdlib/strings.ts` |
| `isWellFormed`, `toWellFormed` | new `src/runtime/wasmgc/values/` body over `stringScan` | the scan of `escape` | `src/codegen/wellformed-native.ts` |
| Date texts | new `src/ir/program/date-texts.ts` | parts of the text of `toString` (`src/stdlib/date/text.ts`, #8884) | none |
| `toJSON` | new `date-to-json.ts` | ToPrimitive, the method call | `src/codegen/date-*` |
| `Date.prototype[@@toPrimitive]` | the catalog's "value under a well-known symbol" rows, `date-to-primitive.ts` | `ordinaryToPrimitive` | none |

What is not supported is refused by name: `normalize` of a string that may change under the asked form (the Unicode
tables are not on the IR path).

**Acceptance.** The files of A to D pass; the guard list keeps passing; a program that names none of the methods keeps its
bytes. Quality: no second copy of a scan, a surrogate test or a length limit; new modules have one concern each.

## Result

Measured 2026-12-24 with `TEST262_COMPILER_PATH=ir`, standalone. The merge is 58a421f64d, of main a55b4a82d5.

| List | Base 93444e9a1 | The lane alone | After the merge of main |
|---|---|---|---|
| The gap (199 files) | 0 | 181 | 175 |
| The guard (120 files) | not run | 120 | 120 |

The six files between 181 and 175 all need `Symbol.prototype[@@toPrimitive]`, which this issue no longer brings (#8994).

- **Byte identity** (before the merge): `scripts/prepared-byte-identity.mts` gives the same 805 lines on base and head. Those programs hardly
  use built-ins, so ten small ones that do (join, indexOf, sort, replace, exec, Date, Symbol, computed reads) were compared
  too: only the two whose answer changed differ (`"abc".at(0)`; the text of an `Object.create(p)`).
- **Removed:** the String-object special case of the Array methods, the "rootless chain" stop, the second table
  of accessor ids.
- **Tests:** `tests/issue-8903-realm-builtin-algorithms.test.ts` compares 11 programs with Node. Tests that pinned a removed
  stop now compare with Node.

### Left

| Files | Why |
|---|---|
| `Function/prototype/{apply,call}/S15.3.4.{3,4}_A1_T{1,2}`, `bind/15.3.4.5-2-1` (5) | `new` of a function whose `prototype` is a function |
| `Function/prototype/bind/{S15.3.4.5_A5,instance-length-default-value}` (2) | `new` of a bound `Date`; `bind` of a function whose `length` was redefined or deleted |
| `Array/prototype/{indexOf,lastIndexOf}/calls-only-has-on-prototype-after-length-zeroed`, `splice/create-proxy`, `isPrototypeOf/arg-is-proxy`, `Symbol.hasInstance/value-get-prototype-of-err`, `__proto__/set-cycle-shadowed` (6) | a Proxy as prototype, callee or species result |
| `String/prototype/normalize/return-normalized-string{,-from-coerced-form}` (2) | the Unicode normalization tables are not on the IR path; a string a form may change stops by name, unified ideographs excepted |
| `String/prototype/replace/regexp-capture-by-index` (1) | a replacement template beyond the native one |
| `Date/prototype/toJSON/to-object` (1) | a Symbol as the receiver of `toJSON` |
| `Symbol/prototype/Symbol.toPrimitive/{prop-desc,this-val-non-obj,this-val-obj-non-symbol-wrapper,this-val-obj-symbol-wrapper,this-val-symbol}`, `String/prototype/indexOf/{position-tointeger,searchstring-tostring}-errors` (7) | `Symbol.prototype[@@toPrimitive]`, #8994 |

Limits no file of the gap shows:

| What | Answer here |
|---|---|
| A member access by an object that converts to a Symbol (`o[Object(sym)]`, `Reflect.get(o, k)`) | stops by name (`keyTextOf` in `dynamic-member-access.ts`); `in`, `Reflect.has`, `hasOwnProperty` and object literals take such a key |
| The order of `localeCompare` | by code units: `C`, `a`, `b`, where Node answers `a`, `b`, `C` |
| `localeCompare` of two different strings of which one holds a code unit from U+0300 on that is no unified ideograph | stops by name: without the Unicode tables canonically equivalent strings (`"\u00e9"`, `"e\u0301"`) cannot be told from others |
| `padStart`, `padEnd` to hundreds of millions of characters | traps, as `repeat` does on main |
