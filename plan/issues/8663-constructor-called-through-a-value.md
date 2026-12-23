---
id: 8663
title: "Prepared path: Array, RegExp, Date, the Errors, Map, Promise and the buffers called or constructed through a value"
status: ready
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

**Yield: not measured.** 3 test262 files write `C.call(` or `C.apply(` with one of these constructors (a text search, no
run). Files that reach one through a variable, a callback or `constructor` are not counted. Count them by the abort's text
in a run of the corpus before this is built.

## Implementation Plan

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
  number, and none at all; `Date` without `new` answers the string and ignores its arguments.
- The row of `tests/issue-7739-identity-only-named-abort.test.ts` becomes a comparison with Node.
- No pass is lost on the test262 files of these constructors' directories.
- Size and speed: a program that uses no constructor as a value is byte-identical.
- Quality: one list of held constructors; `wrapperUse` is not copied.
