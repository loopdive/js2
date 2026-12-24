---
id: 8897
title: "Prepared path: the global object holds its functions, written built-ins and Script functions"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: global-object
goal: ir-full-coverage
sprint: current
depends_on: [8679, 8718]
related: [8143, 8213, 8414, 8551, 8572, 8135]
assignee: "ttraenkler/lane-globals"
loc-budget-allow:
  # 2026-12-24 (#8897): the rows and selectors of the four number functions, next to the text functions' in the one
  # catalog that lists the realm's rows.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-24 (#8897): one more quantifier rule of the ambient-binding predicate this module owns.
  - src/ir/modules/module-bindings.ts
---

# #8897 — keys of the global object the Prepared path still lacks

## Problem

171 Test262 files stop at `native-realm:builtins:unmodelled:%GlobalObject%` or are refused with "identifier … is not in
scope" (IR path, standalone, tree at 93444e9a1, 2026-12-24: 133 fail, 38 compile errors, 0 pass). 99 of them call
`$262.createRealm()` and need a second realm, which is another change. The other 72 need one of these:

| Cause | Example |
|---|---|
| `parseInt`, `parseFloat`, `isNaN`, `isFinite` have no function object | `verifyProperty(this, "parseInt", …)`, `[].map(parseFloat)` |
| the checker takes `globalThis.x = v` for a declaration of `x` | `globalThis.x = 1; x`: "not in scope" |
| a built-in the program writes as a member is not stored | `globalThis.parseInt = f; parseInt("1")` |
| a Script's function declaration is no property | `globalThis.$DONE = f; $DONE()`, `verifyProperty(this, "f", …)` |
| `with (globalThis)` stores no `var` | `var v = 1; with (globalThis) { v; }` |
| nothing proves a key absent for a called sloppy function | `(function () { this.k = 1; })()` |

## Implementation Plan

The object stores a key only if the program can reach it by a name spelled beside the object. #8679 has the rule for
built-ins, #8143 for `var`s. This change makes the two rules cover the rest.

| Part | Where |
|---|---|
| the four number functions as realm rows, with the text functions of #8572 in one family | `native-realm-catalog.ts`, `realm-unlisted-members.ts`, `realm-string-functions.ts` |
| their algorithms when called through a value: the contracts and tests of the direct calls | new `ir/program/global-function-algorithms.ts`; `testsNumber` is taken out of `dynamic-number-predicates.ts`, `int32` out of `dynamic-atomics.ts` |
| names spelled beside the object: also a written member and an alias (`var g = this`) | `global-names-by-key.ts`, one scan for built-ins and functions |
| a write of the object's member declares nothing | `isGlobalPropertyWrite` in `shared/binding-writes.ts`, asked by the three places that read declarations |
| a function declaration whose binding is its property | new `ir/realm/script-function-properties.ts`; module-init's prologue stores the function object, references read the property as a `var`'s do |
| `with (globalThis)`, a called function's `this` | `script-var-properties.ts`, `global-object-escape.ts` |
| a built-in without [[Construct]] as an array's species is the TypeError, not the abort | `dynamic-array-species.ts` |

**The old code.** `src/codegen/standalone-global-functions.ts` (one lasting function object per global function, writable
and configurable, not enumerable) and `src/codegen/global-function-bindings.ts` (#4394: a Script's functions seeded on
the global object at the top of module-init) have the same model. No code was copied: they emit Wasm directly. The old
seeding stores a copy of the function; here the property is the binding.

**Acceptance.** No wrong answer: a program outside the rule still aborts or is refused by name. A program that uses none of
this keeps its bytes. No second scan, and no second algorithm for a function that has one.

## Result

Measured on 2026-12-24 with the Test262 runner (IR path, standalone), base 93444e9a1 against this branch, per file:

| List | Base | Head |
|---|---|---|
| gap, 171 files | 0 pass | 59 pass |
| of them without `$262.createRealm()`, 72 files | 0 pass | 59 pass |
| guard, 120 files | 116 pass, 4 compile timeouts | 120 pass |

The 805 programs of `scripts/prepared-byte-identity.mts` have the same answer on both trees: 762 the same bytes, 43 the
same refusal. A program that reads the global object by a computed key (#8551) now holds the four number functions too.

**Left, of the 72:**

| Files | What they need |
|---|---|
| `forEach/15.4.4.18-5-25`, `some/15.4.4.17-5-25`, `filter/15.4.4.20-5-30`, `try/12.14-13` | the key table where a sloppy function is called through a value |
| `Object/S15.2_A1`, `S11.2.1_A4_T1`, `global/global-object` | a built-in read as a member (`this.Object`). Tried and taken back: the runner's `createRealm` reads about 20 built-ins that way in every test, and 8 guard files lost `new Proxy(…)` and the like |
| `getOwnPropertyNames/15.2.3.4-4-1`, `defineProperties/15.2.3.7-2-18` | the own keys of the global object |
| `script-decl-func-err-non-extensible`, `script-decl-var-err` | `Object.preventExtensions` of the global object |
| `getOwnPropertyDescriptor/15.2.3.3-4-4` | `eval` as a value |
| `function/S13.2.2_A19_T7` | a `var` declared in a `with` body as a property |

The other 99 call `$262.createRealm()`: they need a second realm.

PR 8298 (#8213, on hold) has the four functions in another form: a direct call there ignored a replaced global. Here the bare
name reads the property once the source writes it. Its `eval` part is not covered.

## Tests

- `tests/issue-8897-prepared-global-object-keys.test.ts`, each program against Node's answer.
- Tests that pinned the old refusals now expect Node's answer: #7354 (`isNaN`, `typeof`, G1, Str2), #7608, #7697, #8551,
  #8572, #8612, #8679. #3518 lists the four new callable rows.
