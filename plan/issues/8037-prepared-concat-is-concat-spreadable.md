---
id: 8037
title: "Prepared IR path: Array.prototype.concat honours @@isConcatSpreadable in programs that name Symbol"
status: done
assignee: ttraenkler/claude-ir-concat-spreadable
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: implementation
area: ir
language_feature: arrays
goal: ir-full-coverage
sprint: current
related: [7770, 7934, 8090]
---

# #8037 — `Array.prototype.concat` in programs that name `Symbol`

## Problem

The Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) withheld its `Array.prototype.concat`
algorithm (#7770) from every program that names `Symbol`, because the algorithm spread by IsArray alone and did not
read `@@isConcatSpreadable`. Two exclusions did it: the rung filter in
`src/ir/program/dynamic-prototype-methods.ts` and `methodValues.delete("concat")` in `src/ir/source-plain-objects.ts`.
A call then reached the realm's built-in caller and ended at the run-time abort
"call through a value of a built-in the realm cannot call".

Repro: `var a = [1]; var b = a.concat([2]); var s = Symbol.iterator;`

The test262 harness `testTypedArray.js` calls `concat` and names `Symbol`, so (measured 2026-12-15 on the #8090
branch, now merged) 224 of the 249-file ES2015 TypedArray subset below stopped at that abort in the harness code.

## Implementation Plan

- **Module:** `src/ir/program/dynamic-array-concat.ts`, the existing concat algorithm. One private helper,
  `concatSpreadable`, implements §23.1.3.2.1 IsConcatSpreadable: for an object (`IS_OBJECT` kinds),
  Get(O, @@isConcatSpreadable) through the realm's `js.object.get` with the interned well-known symbol
  (`wellKnownSymbol`, `dynamic-symbol.ts`), then ToBoolean (`js.value.to_boolean`) unless it is `undefined`, else
  IsArray; a primitive is `false`. `append` takes IsArray and asks the helper for the spread condition, so the
  receiver (whose IsArray ArraySpeciesCreate already computed) and each argument share one path. A spread item's
  length is now `lengthOfArrayLike` (`dynamic-array-like.ts`, ToLength) instead of a bare unbox of `length`, which
  was wrong for an object, negative or non-number `length`.
- **Reuse:** `isArrayValue` / `arraySpeciesCreate` (`dynamic-array-species.ts`), `wellKnownSymbol`, `b.kindChain`,
  `lengthOfArrayLike`; the gate `b.admitted.includes("symbol")` is the one `arraySpeciesCreate` uses for `@@species`.
  Where the program holds no Symbol no property can have the key, so the helper answers IsArray itself and adds no
  `@@isConcatSpreadable` read. The ToLength read of a spread item's `length` applies to every concat call, with or
  without `Symbol`, so the emitted concat code changes for every program that calls it (the full ES5 guard covers it).
- **Folded duplicates (review):** the Get of a well-known symbol property and its test for `undefined` (or `null`),
  written in `unlessSymbolProtocol`, `TypedArray.from`'s `@@iterator` read and this helper, becomes one
  `readSymbolProperty` (`dynamic-symbol.ts`); the test "names `Symbol` but the realm holds none", written three ways
  (ToPrimitive, Object.prototype.toString, the concat `methodValues` exclusion), becomes `namesUnheldSymbol`
  (`dynamic-value-kinds.ts`). Both emit the same instructions as before for their existing users.
- **Removed:** the rung filter. The `methodValues` exclusion narrows to a program that names `Symbol` without
  holding the realm's (a binding of its own): there ToPrimitive of an object refuses at compile time, which a
  detached concat body needs, so a read of `concat` there still answers the builtin without its body.
- **Acceptance:**
  - `tests/issue-8037-prepared-concat-spreadable.test.ts` agrees with Node: concat in a Symbol-naming program, a
    spreadable array-like (holes kept), a falsy flag on an array receiver and argument, getter order per item,
    primitives and a spreadable function, a shadowed `Symbol` binding. `tests/prepared-array-concat.test.ts` still
    passes.
  - Measured base vs branch on the 249-file TypedArray subset and the 49 ES2015 `built-ins/Array/prototype/concat`
    files; ES5 guard 0 pass → not-pass.
  - Code quality: one helper next to the algorithm it serves, no second spread path for the receiver, no new
    module, no duplicated symbol-gate logic.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real --timeout-s 400`, 2026-12-16, base = main a68dffe5
(`/home/user/wt-base`), branch = this change. The box ran 6 lanes on 4 cores (load 25-37), so the 60 s default
timeout was raised and the TypedArray subset was cut to a quarter.

| Subset | Base pass | Branch pass | pass → not-pass |
| --- | --- | --- | --- |
| ES2015 `built-ins/Array/prototype/concat` (49) | 1 | 28 | 0 |
| ES2015 TypedArray sample: every 4th of the 249-file subset (63) | 3 | 8 | 0 |
| ES5 `built-ins/Array/prototype/concat` (9) | 9 | 9 | 0 |
| ES5 guard: the 107 files of `s5.txt` whose source or includes name `Symbol` or `concat` (base `s5-main.jsonl`) | 37 | 71 | 0 |

The ES5 gains are base rows that timed out under load, not real gains. Every other file of the sample names neither,
and its emitted code is unchanged.

TypedArray sample, branch buckets: 23 `unmodelled %TypedArray.prototype%`, 13 "call through a value of a built-in
the realm cannot call", 8 pass, 6 child crashes (load; base 5), 2 each `unmodelled %TypedArray%`,
`unmodelled %Float64Array%`, `Reflect.construct of a built-in target`. Base: 52 of 63 stopped at the concat abort.
The 13 remaining built-in-call aborts are all tests passing `excludeArgFactories` (`["immutable"]`), where
`testTypedArray.js` calls `ctorArgFactories.slice()`: Array.prototype.slice is not held. Left for its own issue.

Concat files still failing: `@@species` of a constructor (8, #7934's abort), Proxy (6), TypedArray/RegExp/realm
receivers (5, unmodelled), `Number.MAX_SAFE_INTEGER` (1), `parseInt` (1).

Tests: `tests/issue-8037-prepared-concat-spreadable.test.ts` (7 Node-agreement cases) and
`tests/prepared-array-concat.test.ts` pass.
