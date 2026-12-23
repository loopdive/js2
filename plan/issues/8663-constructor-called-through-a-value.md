---
id: 8663
title: "Prepared path: Array, RegExp, Date, the Errors, Map, Promise and the buffers called or constructed through a value"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: medium
task_type: feature
area: ir
language_feature: builtin-constructors
goal: ir-full-coverage
sprint: current
parent: 7557
related: [8142, 8455, 8544, 8585, 8593]
---

# A constructor called or constructed through a value

## Problem

`var A = Array; A(3)` does not run on the Prepared path. A constructor of the realm answers through a value only if it is
`Object`, `String`, `Number`, `Boolean`, `Symbol`, `BigInt` or a TypedArray (#8142, #7978). Each program below ran on main
8543235393, 2026-12-23, `standalone`, and was compared with Node 22.23.5; `id` is `function id(x) { return x; }`.

| Program | Node | Main |
|---|---|---|
| `id(Array).call(undefined, 3)`, `id(Array).apply(null, [1, 2])`, `Array.call(undefined, 2)`, `[1, 2].map(Array)` | an array | abort at run time |
| `id(Array)(3)`, `var A = Array; A(3)`, `id(RegExp)("a", "g")`, `id(Error)("m")`, `id(Date)(0)` | the object, the string of Date | refused: "js.closure.call:1 in a program that creates no function value" |
| `id(Map)()` | TypeError | refused, the same text |
| `id(Promise)(function () {})` | TypeError | abort at run time |
| `new (id(C))(…)` for Array, RegExp, Error, TypeError, Date, Map, Set, Promise, ArrayBuffer | the object | abort at run time |
| `[Array, Object, String][i]()`, `new [Error, TypeError][i]("x")` | the objects | abort, refused |
| `id(Object)(1)`, `id(Symbol)("d")`, `id(BigInt)(5)`, `new (id(Object))()` | | equal |

The abort is "call through a value of a built-in the realm cannot call"; `tests/issue-7739-identity-only-named-abort.test.ts`
pins it for `id(Array).call(undefined, 3)` (#8544).

**Yield, measured 2026-12-23 with a prototype:** 17 test262 files: 13 of the 36 files of `Error/prototype/stack` (on issue
8686's branch, b25eae8e5a), whose harness helper `throwsWith(TypeError, …)` calls the constructor it gets, and 4 of 611
other files (on 5d825e0c60).

## Implementation Plan

Target structure: one list `VALUE_CONSTRUCTORS` in the realm's constructor table, one question `constructorUse` at the
source, one `heldConstructors` for what a program holds. No new ladder and no new intrinsic.

The constructions exist: `dynamicRealmConstruction` maps every family to its module, and the call through a value already
passes through it for the held ones. What is missing is that the program *holds* the other constructors.

| Module | Change |
|---|---|
| `src/ir/objects/source-plain-objects.ts` | `methodValues` takes the name of a constructor of any family that is used as a value. Today only the wrappers ask (`wrapperUse`); the question becomes one for all constructors |
| `src/ir/program/dynamic-held-constructors.ts` | `heldConstructors` lists the families whose construction can run, in place of the fixed names |

- The rung, the shared function (`__realm_builtin:%Array%`, #8455) and the shared `new` (`__construct:<n>`, #8585) then come
  from the list. No second ladder, no new intrinsic.
- An untyped value may be any held constructor, so the list decides what every program pays. A constructor counts as held
  only where the source uses its name as a value: `Array(3)`, `new Date()`, `x instanceof Map` and `Array.isArray` do not.
- `f(…)` in a program whose only function values are these built-ins compiles, because a held built-in creates the
  dispatcher (as `Object` does today).
- A call without `new` of Map, Set, WeakMap, WeakSet, Promise and the buffers is a TypeError: see that each family's
  construction answers it for a call, or ask IsConstructor's marks in one place.
- `o.constructor` reads a constructor whose name the source does not spell. That stays the abort.

Not in scope: `Function` (dynamic code) and `Proxy`; `Reflect.construct` with another newTarget (#8593).

Acceptance

- Correctness: every row of the table equals Node; `Array` keeps its RangeError for a bad length, one argument that is no
  number, and none at all; `Date` without `new` ends at its named abort until Date.prototype.toString
  exists.
- The row of `tests/issue-7739-identity-only-named-abort.test.ts` becomes a comparison with Node.
- No pass is lost on the test262 files of these constructors' directories.
- Size and speed: a program that uses no constructor as a value is byte-identical.
- Quality: one list of held constructors; `wrapperUse` is not copied.

## Result (2026-12-23)

- `VALUE_CONSTRUCTORS` and `constructorUse` replace the fixed names and `wrapperUse`. `Array` called through a value takes
  every argument of the call (`arrayOfArguments`), not the three the built-in caller's vector passes on.
- Holding a constructor never refuses a program. Where its construction has no Prepared form (`RegExp` in a program that
  names `Symbol`, an Error in one with its own `Symbol` binding), the construction is a run-time abort by that reason.
- A collection or `AggregateError` constructed through a value may iterate any iterable, so its use as a value counts as an
  iteration.
- InstallErrorCause read `cause` by the computed member access, which knows every kind. It is Get of an Object, which the
  options of `Uint8Array.fromBase64` had written out too: both ask `getOfObject` (`dynamic-proxy.ts`).

Measured on dc32c42a92 against its base cc38cc9d19 (PR 8571's head), `TEST262_COMPILER_PATH=ir` harness, 2026-12-23:

| Run | Base | Head |
|---|---|---|
| 611 test262 files (ES2026 outside Temporal, and files a text search finds using a constructor as a value) | 246 pass | 250 pass, none lost |
| binary size, random sample of the corpus without Temporal (120 drawn, 69 compile) | 12,761,042 bytes | 12,788,153 (+0.21 %; 49 files unchanged, one +8.3 KB, the others under 2 KB) |
| compile time of those 69 | 181.5 s | 182.6 s |
| binary size, random sample of the 611 files (80 drawn, 63 compile) | 16,004,448 bytes | 16,242,439 (+1.49 %) |
| 805 proving programs | | byte-identical |

Five of those 63 grow by more than 9 KB. The three largest (44 KB) hand `RegExp` itself on (`escape.call(RegExp, …)`), so
the program now holds the pattern compiler that `new` through that value reaches.

With PR 8651 (issue 8686, b25eae8e5a) merged in, 29 of the 36 files of `Error/prototype/stack` and `isError/fake-errors`
pass; without this change 16 do.

Left out:

- A constructor handed to a function of the source counts as a value, also where that function only compares it
  (`assert.throws(TypeError, …)`), and brings its construction. The reviewer's figures, in bytes:
  `function n(C) { return C.name; } n(RegExp)` 33,942 → 95,447; `t(TypeError, f)` that only compares 27,158 → 46,331;
  `n(Map) + n(Set)` 47,713 → 57,600. Issue #8749 is to remove that.
- `Date` without `new` (needs Date.prototype.toString), and a constructor reached only as `o.constructor`.
- `new Set(s)` where only the value is a string is refused at run time ("Set entries over a string"), for the global's own
  `new` as through a value.
