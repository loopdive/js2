---
id: 9345
title: "IR path: three runtime gaps that stop npm packages' own tests: built-ins read off globalThis, Array methods on a string, dates such as 24-Jun-2026"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir
language_feature: global-object, array-methods, date-parse
goal: npm-library-support
sprint: current
parent: 7354
related: [8754, 8679, 7694, 8552, 9132]
---

# Three runtime gaps that stop npm packages' own tests

## Problem

The upstream test suites of the packages on the npm page, run on the IR path (measured 2026-12-25, main `93452ab2b` with
the open IR pull requests), stop at three gaps that no package-specific code causes:

| Program | Before | Hits |
|---|---|---|
| `const S = globalThis.Symbol`, `new globalThis.Map()`, `const { Map } = globalThis` | trap `unmodelled:%GlobalObject%` | lodash (whole suite), every package with a `_root` / `freeGlobal` idiom |
| `typeof globalThis.Map` in a program that also stores a computed key (`o[k] = v`) | the same trap | the same |
| `Array.prototype.some.call("a b", f)`, `[].slice.call(text)`, `slice.call(text)` | `needs an unheld primitive wrapper` | prettier's whitespace tests (46) |
| `new Date("Wed, 24-Jun-2026 22:30:33 GMT")` | Invalid Date | cookie (24 tests) |

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/realm/builtin-global-binding.ts` | `unchangedGlobalMember` no longer asks whether *any* object may get the key. The global object does not store such a key, so a write no source spells beside it aborts at run time, and the read is the built-in. `globalMemberValues`: the names a program reads as a value this way |
| `src/ir/dynamic/source-dynamic-contracts.ts` | the realm holds those names (`readableGlobalNames`), as it does for a computed read |
| `src/ir/from-ast.ts`, `src/ir/functions/function-object-lowering.ts` | such a member lowers to the realm's built-in, as its bare name does |
| `src/ir/realm/global-names-by-key.ts` | a called or optional member (`globalThis.String(1)`, `globalThis?.Map`) and a pattern (`const { Map } = globalThis`) ask the object itself: their names are stored on it |
| `src/ir/objects/borrowed-array-methods.ts` (new) | whether a call may pass a string to an Array method (`X.m.call(v)`, `.apply`, a variable that takes `m`); then the realm holds String objects |
| `src/ir/program/dynamic-array-like.ts` and its callers | **removed**: `STRING_ELEMENTS` and the abort of the reading Array methods on a String object, but for `keys`, `values` and `entries`. The kernel's index operations read a String object's characters since #8552, so the guard was out of date; `indexOf`'s own abort and the one of `apply` go with it |
| `src/runtime/wasmgc/values/date-parse-body.ts` | `-` or spaces between day, month and year, the day first, whole month and weekday names, a comma after the day, the month or the year, any word but a month before the date, years of one to six digits (V8's: below 50 is 20xx, below 100 is 19xx) |

Acceptance

- Every program of `tests/issue-9345-npm-suite-runtime-gaps.test.ts` agrees with Node.
- `typeof globalThis.Map` still holds nothing (#8754's size test).
- Quality: no second fold, no second table of names; one guard less in the array algorithms.

Date texts V8 rejects are rejected too: an offset without a time or a zone name (`24 Jun 2026 +0200`), a word glued to
the time (`10:20PM`).

Not covered: `keys`, `values`, `entries` on a string (clear error); a fraction of a second outside of the ISO format
(PR 9129); an offset glued to the year (`24-Jun-2026-0800`, which V8 ignores; here no date); `push`, `unshift`, `splice` with arguments on a string (they throw in Node, and here with a clear error);
`globalThis.globalThis`; `globalThis.encodeURIComponent` (PR 8944).

## Result

- prettier's whitespace tests: 0 to 46 of 46. cookie's 24 dates and lodash's start-up are covered by the test file.
- `scripts/prepared-byte-identity.mts`: all 805 programs byte-identical to main `1778ad72d`.
- Tests that expected the old aborts now compare with Node: `issue-7560-apply` (a String object as the list),
  `issue-7608-globalthis`, `issue-7693-string-members`, `issue-8754-global-feature-tests`, `prepared-array-index-of`.
