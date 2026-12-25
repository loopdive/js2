---
id: 8897
title: "Prepared path: the global object holds Script functions and the string functions, and `with (globalThis)`"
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
parent: 8896
depends_on: [8679, 8718, 8213]
related: [8143, 8301, 8414, 8551, 8572, 8135]
assignee: "ttraenkler/lane-globals"
---

# #8897 — keys of the global object the Prepared path still lacks

## Problem

171 Test262 files stop at `native-realm:builtins:unmodelled:%GlobalObject%` or were refused with "identifier … is not in
scope" (IR path, standalone). 99 of them call `$262.createRealm()` and need a second realm, which is another change. On
main 9b3145dd9c with #8213 (PR 8298) merged, 23 of the other 72 pass. The rest need one of these:

| Cause | Example |
|---|---|
| `decodeURI`, `encodeURI`, …, `escape`, `unescape` are not stored for a name beside the object | `verifyProperty(this, "decodeURI", …)` |
| the names are found beside `this` and `globalThis` only | `var g = this; Object.getOwnPropertyDescriptor(g, "decodeURI")` |
| a Script's function declaration is no property | `globalThis.$DONE = f; $DONE()`, `verifyProperty(this, "f", …)` |
| `with (globalThis)` stores no `var` | `var v = 1; with (globalThis) { v; }` |
| a built-in that is no constructor, as an array's species, aborts | `a.constructor[Symbol.species] = parseInt; a.slice()` |

## Implementation Plan

The object stores a key only if the program can reach it by a name spelled beside the object. #8679 has the rule for
built-ins, #8143 for `var`s, #8213 for the number functions. This change makes the first two cover the rest.

| Part | Where |
|---|---|
| the string functions of #8572 among the built-ins stored by name (#8679) | `HELD_GLOBALS` in `builtin-prototype-keys.ts` |
| names spelled beside the object: also beside a name the program gives the object (#9132); one scan with its rules, for built-ins and functions | `global-names-by-key.ts` |
| a function declaration whose binding is its property | new `ir/realm/script-function-properties.ts`; module-init's prologue stores the function object, references read the property as a `var`'s do |
| `with (globalThis)` | `script-var-properties.ts` |
| a built-in without [[Construct]] as an array's species is the TypeError, not the abort | on main since #9136, `dynamic-array-species.ts` |

**Names the Script declares.** The object stores no built-in for a name a Script declaration may bind (function, `var`
with a value, `let`, `class`), neither for a name beside the object nor (#8762) for one the program writes: its property is the declaration's. A `var X;` without a value leaves the built-in. An alias
of the object (`var g = this`, #9132's `root = freeSelf || Function("return this")()`) is found by its binding, and by its
text only where the checker resolves none. An access that reaches such a key aborts by name (`verify(this, "Map")`
beside `function Map(){}`; main answered it with the built-in's attributes); a program that only passes the name as text runs.

**Two scans stay.** Which functions are properties is asked before the receivers of the calls and the realm's pristine names
are known, and the scan for `var`s (`script-var-properties.ts`) needs both; so they do not share one walk or one
`with (globalThis)` test.

**The old code.** `src/codegen/global-function-bindings.ts` (#4394: a Script's functions seeded on the global object at
the top of module-init) has the same model. No code was copied: it emits Wasm directly. The old seeding stores a copy
of the function; here the property is the binding.

**Acceptance.** No wrong answer: a program outside the rule still aborts or is refused by name. A program that uses none
of this keeps its bytes. No second scan, and no second algorithm for a function that has one.

## What was dropped on the way

The first version was written on main 93444e9a1. Main and #8213 have since gained parts of it, so theirs were taken whole:

| Part of the first version | Now |
|---|---|
| `parseInt`, `parseFloat`, `isNaN`, `isFinite` as realm functions | #8213's rows and live reads |
| their algorithms when called through a value (`[].map(parseFloat)`) | dropped: no file of the lists needs it. The call aborts by name |
| a replaced number function read by a direct call | dropped: no file. #8213 leaves the property out, so the write aborts |
| a write of a member that is no declaration (`globalThis.x = 1; x`), a written `globalThis.Map = …` | dropped: no file. Refused by name |
| the `this` of a called sloppy function | #8813's receiver answer |

## Result

Measured on 2026-12-24 with the Test262 runner (IR path, standalone), per file. Base: main 9b3145dd9c with PR 8298
(b8fad816e4) merged. Head: the same with this change.

| List | Base | Head |
|---|---|---|
| gap without `$262.createRealm()`, 72 files | 23 pass | 60 pass, none lost |
| guard, 120 files | 120 pass | 120 pass |

The 805 programs of `scripts/prepared-byte-identity.mts` have the same answer on both trees: 769 the same bytes, 35 the
same refusal, 1 the same error.

**Speed.** `fib(32)` as a Script function, median of 7 runs in Node, 2026-12-24: 84.1 ms on this tree, 84.3 ms on main, the
same bytes. With `Object.getOwnPropertyDescriptor(this, "fib")` in the program it takes 152.7 ms, since each call reads the
property; main aborts for that program.

The 37 files: 18 `unscopables-with*`, 6 `prop-desc` of the string functions, 5 `create-species-non-ctor`, 4
`asyncHelpers-*`, 3 `getOwnPropertyDescriptor/15.2.3.3-4-9` to `-11`, `decl-func`.

**Left, of the 72:**

| Files | What they need |
|---|---|
| `forEach/15.4.4.18-5-25`, `some/15.4.4.17-5-25`, `filter/15.4.4.20-5-30`, `try/12.14-13` | the key table where a sloppy function is called through a value |
| `Object/S15.2_A1`, `S11.2.1_A4_T1`, `global/global-object` | a built-in read as a member (`this.Object`). Tried in the first version and taken back: the runner's `createRealm` reads about 20 built-ins that way in every test, and 8 guard files lost `new Proxy(…)` and the like |
| `getOwnPropertyNames/15.2.3.4-4-1`, `defineProperties/15.2.3.7-2-18` | the own keys of the global object |
| `script-decl-func-err-non-extensible`, `script-decl-var-err` | `Object.preventExtensions` of the global object |
| `function/S13.2.2_A19_T7` | a `var` declared in a `with` body as a property |

The other 99 call `$262.createRealm()`: they need a second realm.

## Tests

- `tests/issue-8897-prepared-global-object-keys.test.ts`, each program against Node's answer.
- Tests that pinned the old aborts now expect Node's answer or spell the object differently: #7608, #8572, #8679.
- #8679's three rows of a `var` with a value named like a stored built-in expect the abort at the access, no longer a refusal
  of the program.
- After the merge with main 9ac24ae032 (#8762, #9132) four rows of #8572 and one of #8754, writes through `var g = globalThis`,
  compare with Node instead of expecting the abort.
- Not from this change: five cases of `issue-8301-guarded-function-binding`, one of `issue-7354-str2-to-string` and one of
  `issue-7354-g1-refusals-and-aborts` fail the same way on main 9b3145dd9c.
