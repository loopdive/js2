---
id: 8968
title: "IR: a computed key makes every Math call dynamic, and helpers box the numbers they take"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
es_edition: multi
goal: performance
related: [8886, 8951, 7628, 8890, 8832]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #8968 — Numbers that pass through helper functions

## Problem

After #8951 the 198 js2 programs of glorp take 8.4x V8's time on WasmGC (geometric mean, 2026-12-24). Two causes that
small helper functions bring, counted by compiling all of them:

1. **56 programs ask the realm for every `Math` method.** `t1[hash1(k)]` or `a[Math.trunc((lo + hi) / 2)]` reads by a
   key the evaluator of #7628 cannot bound, so the key might name `Object.defineProperty`, which might replace
   `Math.imul`. `cuckoo-hash-table` takes 71x V8's time that way.
2. **100 programs have a helper whose parameter boxes.** `mix(digest, size[i])` passes an element that may be missing,
   and `quot(a, b)` a result of `Math`; #8886 took neither for a number.

## Implementation Plan

| Step | Where |
|---|---|
| the evaluator bounds a `Math` call, a call of the program's functions (what they return), a conditional, and a parameter (what every call passes) | `keyValues` in `src/ir/objects/key-values.ts`, in the one fixpoint of `nameKeyValues` |
| `X[k]` answers a number, or what the program stored in a typed array under a key that may be missing | `MISSING_ELEMENT` in `src/ir/realm/realm-member-writes.ts` |
| a variable called `values` or `entries` is no mention of `Object.values` | `isOwnBinding`, same file |
| which functions have all their calls in sight becomes a module of its own, asked by both proofs | `src/ir/functions/calls-in-sight.ts`, out of `number-parameters.ts` |
| a parameter is a number if every call passes a number, or an element of a typed array where every use applies ToNumber | `src/ir/functions/number-parameters.ts` |
| whether a function can tell a missing element from NaN in its parameter | `missingShown` in `src/ir/functions/missing-element-uses.ts` |
| the call converts what it passes to such a parameter | `isPassedAsNumber` in `src/checker/declared-numbers.ts`, asked by `number-consumers.ts` and `source-dynamic-contracts.ts` |

**Acceptance:** `tests/issue-8968-numbers-through-helpers.test.ts` on both backends, with the programs in which a key
does name a writer and those that tell `undefined` from NaN; every glorp program keeps its result. One evaluator, one
fixpoint and one scan of calls: no second copy of any.

## Not here

A local that holds an element that may be missing (`p = X[i]; Y[p]`) stays a dynamic value; the thread "Speed up linear
memory number loops" owns that. Four programs still have an unknown key: they pass an array to a helper, which follows
in an issue of its own.

## Result

Programs that lose the direct `Math` calls: 56 before, 4 after. All 198 programs, geometric mean of the time against V8
for the same source (2026-12-24, Node 22.24.0, `wasm-opt -O3`, a shared 4-core cloud machine, so only roughly right).
Every result is the expected one before and after.

| Prepared path | Before (#8951) | After |
|---|---|---|
| WasmGC | 8.4x | 6.5x |
| linear memory | 9.0x | 6.8x |

`cuckoo-hash-table` goes from 71x to 23x, `rolling-median-deglitch` from 64x to 26x. Programs that looked slower in one
run were not in a second one.

Two older tests asserted that a conditional key and a missing key are unknown. Each now has a value that really is.

## Review

A review with fresh context rejected the first version. Each finding is fixed and has a test:

| Finding | Fix |
|---|---|
| a store under the key `undefined` crashed the compiler | the store has no receiver to ask about |
| `function f(v, w = v)` and `{ v }` told `undefined` from NaN unseen | the uses of a parameter are those in the whole function, by the symbol of the value |
| a key missing from a typed array can answer from a replaced prototype | any prototype writer, or a store under `undefined` or `__proto__`, makes such a read unknown |
| the tests of a replaced `Math` passed for another reason | split names, each with a control row whose name is harmless |
| two copies of the Math check, a long closure, a mode by object identity | `numberMathCallee`, `missing-element-uses.ts`, an optional argument |

A second review of the corrected version found, each fixed with a test as well:

| Finding | Fix |
|---|---|
| a `break` before the end of a `case` was missed, so a function that may end without a value counted as one that returns a number | `switchAllPathsTerminate` rejects any `break` of its switch |
| `f(1.5, ...rest)` no longer compiled | a call that spreads an array passes nothing known |
| a `var` before its value was no missing key | every read of a typed array includes what a missing key may have stored; `MAY_BE_MISSING` is gone |
| the analysis row of the spelled writers proved nothing; `resultMayBeOther` repeated `returnedExpressions` | row removed (their answers are still compared), helper used |

Rebutted: a function of 1,000 parameters takes 6 s and a sum of 600 terms as an argument overflows the stack (1,200 did
before); no program comes near either. `number-consumers.ts` stays separate, since it asks about one value of the typed program; both share
`isNumericReaderOperator`.
