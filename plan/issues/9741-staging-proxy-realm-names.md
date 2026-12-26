---
id: 9741
title: "Staging tests of test262: second realm, Reflect, own-key lists, function names, `__proto__` in a literal"
status: done
completed: 2026-12-26
assignee: ttraenkler/staging-proxy-realm
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: cross-realm
goal: ir-full-coverage
sprint: current
parent: 9218
related: [9007, 9218, 9401, 8547]
---

# Staging tests: second realm, Reflect, own-key lists, function names

## Problem

33 staging files of test262 fail on the IR path (standalone; main 0a88fdf50, 2026-12-26, `prepared-census.mts --harness
real`): 9 with a second realm, 5 on texts given to `Function`, 19 with a cause of their own. Four of the 19
belong to `claude/es2015-last-nine` (issue 9401's follow-up), which this work does not touch.

## Implementation Plan

1. **Texts of another realm** (`src/ir/realm/`). `realm-code-text.ts` keeps the function that holds the texts;
   `realm-eval-code.ts` writes one text of an `eval` (function declarations, names that the Script binds inside of
   functions), `realm-script-names.ts` finds the Script's names. The function's texts of `new other.Function` use the
   helpers of `src/ir/eval/function-site-texts.ts` instead of a copy. A program of one realm gets the function too where
   it calls `Reflect.construct(Function, …)`.
2. **Species.** ArraySpeciesCreate constructs a built-in species with the shared construction (`constructShared`).
3. **`__proto__: value` in a literal.** The helper answers the literal: where the prototype is a function or a proxy, the
   object that links to it (`linkedObject`).
4. **Own-key lists.** The kernel alone refuses a built-in whose keys the realm does not hold, Object.prototype and
   Function.prototype too (`partialOwnKeyRows`). The front end's identity tests before each list go away.
5. **Names.** A parameter's default names its anonymous function; `__proto__: function () {}` does not. A built-in's
   NativeFunction text has its name, as in V8.
6. Small gaps: `Object.isFrozen` of a built-in, for-in over a number, `Reflect` deleted from the global object, a class
   named like a type alias of the TypeScript library, `Reflect.construct(RegExp, …)`.

Acceptance: the files pass; no test that passes on main fails; the byte identity of the 805 programs is explained where
it changes; no function or file goes past its size budget without a grant.

## Result

Measured 2026-12-26, standalone IR path, `prepared-census.mts --harness real`, merged with main 21ceba4b1:

- 23 of the 33 files pass; four of the others are those of issue 9723. One more, `Proxy/revoked-get-function-realm-typeerror.js`, runs to its end but takes 65 s to
  compile, over the census's limit.
- 189 of the 195 files with the feature `cross-realm` pass, the same as before.
- 801 of the 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes. The other four turn a value that may
  be a function into a string or a number, and hold the names of built-ins now: 445 and 585 grow by 2.0 kB (4 %), 582
  and 804 by less than 0.2 kB.

What still stops, never with a wrong answer:

- `Reflect/defineProperty.js`: `$262.IsHTMLDDA` has to be falsy.
- `Proxy/global-receiver.js`, `Proxy/proxy-proto-lazy-props.js`, `extensions/regress-469625-01.js`: a proxy as the
  prototype of the global object, an `arguments` object or `Array.prototype`. They build on issue 9723.
- `TypedArray/from_realms.js`: needs the names of the second global object by a computed key (issue 9730).
- A literal with a method that uses `super` and a function or a proxy as `__proto__`.
- A text for another realm with a function that calls itself, or that reads a name of the Script in a function, where the
  Script may replace or delete such a name by a key that it does not spell.
- `String` as the species of an array; a `for-in` over a parameter without a type that holds a number.
