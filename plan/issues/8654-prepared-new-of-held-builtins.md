---
id: 8654
title: "Prepared IR path: `new` and a call of a value holding a built-in constructor (Map, Set, RegExp, Promise, Array, Error, Date, …)"
status: done
assignee: ttraenkler/newheld
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: builtins
goal: ir-full-coverage
sprint: current
related: [7978, 8142, 8211, 8276, 8297, 8337, 8441, 8455, 8585, 8593, 8653, 8663]
---

# #8654 — `new u()` where `u` holds a built-in constructor

## Problem (measured)

`const mk = (u) => new u(); mk(Map)` compiles on the Prepared path and ends at a run-time abort. On main `c0fcd26c95`,
2026-12-23, so does `new` through a value of Map, Set, WeakMap, WeakSet, RegExp, Promise, Array, Date, every Error
constructor, ArrayBuffer, DataView and Proxy, and so does a call of one. Only String, Number, Boolean and Object (#8142)
and the TypedArrays (#7978) work. Deno's `makeSafe` constructs its `unsafe` argument this way.

Each of these constructors is constructed by its family's module when the source names it (`dynamicRealmConstruction`).

## Implementation Plan

**Structure.** One table says which constructors a value may hold; one shared function constructs them.

| Module | Change |
|---|---|
| `src/ir/program/builtin-prototype-keys.ts` | `VALUE_CONSTRUCTORS`: the constructors of ten families, a row per family and none per constructor |
| `src/ir/objects/source-held-constructors.ts` | new: `heldConstructorSurvey`, which constructors the program holds, and `constructorUse`, the test the wrappers already had. `programObjects` gains two calls |
| `src/ir/objects/source-constructed-callees.ts` | new: `constructedCallees`, what the source shows of each callee it constructs, on the scope analysis of `ast-scope.ts` and the written names of `intrinsic-prototype-writes.ts` |
| `src/ir/program/dynamic-held-constructors.ts` | the held constructors come from the table. `new`, `Reflect.construct` and a call of an Error or Array constructor ask the shared function `__held_construct(callee, list)` |
| `src/ir/program/dynamic-list-construction.ts` | new: Construct over an argument vector, moved out of `dynamic-builtin-super.ts`, which had it for `super(…)` |
| `src/ir/program/dynamic-construct.ts` | #8585's module names the shared function beside its own `__construct:<operand count>`; its general form ends in the question for the held constructors |
| `src/ir/program/dynamic-error-constructors.ts` | `errorOf`: an error's message and cause for any way to make the object, so the shared function writes them once for all plain errors |
| `src/ir/program/dynamic-function-operations.ts` | `reflectConstruct` takes what constructs a built-in target instead of the abort's text, `constructValue` what a callee that is no source constructor is asked for |
| `src/runtime/wasmgc/values/source-function-object-bodies.ts` | `js.object.is-source-constructor`: IsConstructor of a source function in one test, false for a built-in |

Rules:

- **Written once.** Written at every site, as the wrappers' constructions are, a program with 19 held constructors grew
  by 120 KB and 2.4 s per `new`. A site calls the shared function only for a callee that failed the test every source
  constructor passes; it answers null for a callee it does not hold. String, Number, Boolean and Object stay at the
  site: they are short, and programs that hold only them keep their bytes.
- **A construction the realm refuses at compile time** (RegExp of a possible object in a program that names `Symbol`) is
  the abort by name inside the shared function, not the refusal of a program that may never construct it.
- **Held only where it can be constructed.** Every constructor read as a value is held only if some `new`, or some
  `Reflect.construct` without a newTarget, has a callee that may be any of them. It is none if the callee is
  - a realm constructor's name, a source function or a literal;
  - a local declared before it with a constructor (`var C = RangeError; new C(m)`): the lowering finds that constructor
    itself. The local is a `const`, or nothing else writes it and no other function names it;
  - a name that only ever gets source functions, literals and constructors by their names: the last alone are held. Names
    are compared without their scopes, so a parameter and a function of one name count as unknown, the safe side;
  - a member `x.m` that neither the realm (`constructor`, a constructor's name) nor the source can supply a constructor
    by: `m` is never spelled but as a member read's name or as the target of a function or a literal, nothing is written
    under a computed name, and no `eval` runs.

  Without such a callee a constructor is held only where the source itself shows its call: `Array.apply(…)`,
  `Error.call(…)`, `list.map(Error)`, `var E = Error; E(m)`. So `assert.throws(TypeError, f)` or `x instanceof C` costs
  nothing.
- **A constructor is held only where a dispatcher exists** (top-level code or a source function). Without one, a program
  that merely lists constructors compiled before and must still compile.
- **A class heritage is no value.** `class M extends Map` alone keeps its bytes.

**Acceptance.** Correctness: `tests/issue-8654-new-of-held-builtins.test.ts` agrees with node; programs that hold none of
these constructors in a value, or construct nothing through one, are byte-identical. Quality: nothing per constructor
beyond the family table; one construction over an argument vector for `super`, `Reflect.construct` and calls; no size-budget grant.

### Neighbours

- #8585 (PR 8571, merged) shares a whole `new` per operand count. Its function tests proxy, wrapper or Object, TypedArray
  and source function, in that order; where the callee is no source constructor, main's TypeError or abort, it now asks
  `__held_construct` first. A site main writes in place (a function with a direct entry, a TypedArray of a length) asks
  the same way. Which sites write in place is decided as on main, by the wrappers and `Object` alone.
- #8455 (PR 8536) gives each built-in called through a value a function of its own. The [[Call]] rungs here are ordinary
  rungs of its ladder.
- #8663 (ready) asks for the same calls and constructions. Open after this change: a call through a parameter or an element
  (`id(Array)(3)`) in a program that constructs nothing through a value.
- #8276 (PR 8352) calls Array through a saved value with a rung of its own; the rungs here answer the same calls.
- #8551 (PR 8599) splits `programObjects` into one survey per concern. `source-held-constructors.ts` is such a survey:
  `note(node, read)` in the walk, `reserve(methodValues)` after it, whose answer sets that split's `iterates`. Its copy of
  `wrapperUse` becomes the import of `constructorUse`.
- #8653 splits off the BigInt arrays' family. The table names its families, so theirs stays with the TypedArrays. Its new
  `case` in `dynamic-builtin-super.ts` is covered by the default of `constructionOfList`.

## Result

Measured 2026-12-23 on 4 cores: main `f0aaa67440` (with #8585) and this branch with that main merged. Bytes, then the
best of three compiles in one process.

Programs that construct through a value (main aborts when they do):

| Program | Main | Branch |
|---|--:|--:|
| one site, Map held | 59,347 / 0.41 s | 88,695 / 0.65 s |
| one site, Error held | 30,051 / 0.22 s | 51,211 / 0.31 s |
| six sites, Map and Set held | 62,707 / 0.44 s | 102,778 / 0.87 s |
| one site, seven plain errors held | 59,346 / 0.43 s | 66,226 / 0.46 s |
| three sites, 19 constructors held | 160,953 / 1.21 s | 371,053 / 3.37 s |

**What of this is inherent.** A program that names the same 19 constructors (`new Map(x, y)`, …) costs 416,041 bytes and
4.8 to 5.2 s on main (`6fa09e99ad`), more than the one that holds them; `new Map(a)` by name 86,286 against 83,047 for one
held Map. The growth is the constructions: any iterable iterated once per collection, the pattern compiler (62 kB),
ToString of any value.

### What a program pays that ran on main

**Run time: nothing.** A `new`, in its shared function or at its site, runs the instructions it runs on main, with another function as its one
IsConstructor test. Everything else is in the arm where main threw its TypeError:

```wat
;; main                                          ;; branch
(call $__typeof_function (local.get $1))         (call $__typeof_function (local.get $1))
(call $…js.object.is-constructor                 (call $…js.object.is-source-constructor
 (local.get $1))                                  (local.get $1))
(then get "prototype", create, call, …)          (then get "prototype", create, call, …)   ;; the same
(else throw TypeError)                           (else __held_construct, or throw TypeError)
```

`is-constructor` calls `bag`, which calls `match`, then reads the bag's flags. `is-source-constructor` calls `match` itself,
compares its answer and reads the same flags: one call fewer. The backend's record construction (`record-construction.ts`,
the fast path for `new` of a plain record) knows both tests.

3 million `new` of a source function through a parameter, main and branch alternating, 12 rounds, ns per `new`:

| Program also holds | Main, median / best | Branch, median / best |
|---|--:|--:|
| Map | 86.4 / 84.0 | 89.2 / 87.7 |
| Map, Error | 94.0 / 92.7 | 91.9 / 87.8 |
| Map, Symbol | 96.2 / 92.4 | 99.5 / 96.2 |
| Map, and binds a function | 87.8 / 85.5 | 88.0 / 86.0 |
| Map, String | 89.2 / 87.3 | 91.1 / 88.3 |
| Map, Uint8Array | 167.0 / 161.0 | 171.0 / 163.8 |

The differences are noise: over 24 rounds with a copy of main's module as a third, Map took 85.6 (main), 86.7 (branch) and
86.3 (copy), Map and Symbol 95.8, 96.3 and 95.3, Map and String 91.1, 91.9 and 92.2. When each instance has already run
the loop once, single runs move the median by −8 % to +7 %, in either direction.

**Size.** Byte-identical to main:

| Program | Bytes |
|---|--:|
| `var C = RangeError; new C(m)` in a function | 52,987 |
| `new date.toString()`, TypeError read as a value | 63,696 |
| test262 `Date/prototype/toString/not-a-constructor.js` | 126,753 |
| test262 `Reflect/construct/target-is-not-constructor-throws.js` | 126,472 |
| nine constructors, `x instanceof C` | 117,695 |
| 19 constructors in an array, `new F()` of a source function | 154,655 |

What remains, each with the reason:

| Program | Main | Branch | Why |
|---|--:|--:|---|
| `new u()` of a parameter that only gets source functions, TypeError read as a value | 55,897 | 61,496 | that no caller passes a constructor is a fact about every call of the function, a whole-program flow analysis |
| the same with Array | 52,833 | 54,385 | the same |
| the same with Map | 58,597 | 88,357 | the same |
| a variable that gets a function and, in a branch never taken, Map | 58,181 | 87,969 | which of the two it holds at the `new` depends on the order of execution |
| test262 `new/ctorExpr-isCtor-after-args-eval.js` (`new x(x = Array)`) | 104,222 | 105,489 | the same |
| test262 `Object/defineProperties/not-a-constructor.js` | 123,377 | 131,903 | it mentions `defineProperties` other than as a call, which may write any member; so does any `o[k] = v` beside a `new x.m()` |
| `Array.apply(null, n)` that never runs | 53,304 | 53,971 | the source calls Array there; that it never runs is no fact of the source |
| `Error.call(this, m)` that never runs | 59,213 | 64,196 | the same |
| `list.map(Error)` that never runs | 54,511 | 60,377 | the same |

Of 143 test262 files with their harness 130 are byte-identical, and no verdict changed. Of the other 13 two pass (both in
the table) and eleven fail on main too (`proto-from-ctor-realm`, `$262.createRealm`). The 805 rows of
`scripts/prepared-byte-identity.mts` are equal.

**What the narrower rule gives back**, each an abort or a refusal on main as well:

- a call through a parameter in a program whose only constructions through a value are of known callees
  (`var C = Map; new C(); f(Error)` with `f = (u) => u("m")`): #8663, as in a program that constructs nothing;
- a Map or Set given to a local collection constructor typed `any` where
  the program constructs none by name (`const C: any = Set; new C(new C([1, 2]))`);
- a function that ends in the abort "a dynamic value flows into …" and holds the only constructor
  (`var C = RangeError; new C({ toString() {…} })`): main refuses such a program at compile time (the plan lacks the
  function dispatcher) and so does this branch again. By name the same construction works.

**Refactoring.** `dynamic-builtin-super.ts` 136 → 73 lines (its construction over an argument vector is now shared);
`source-plain-objects.ts` 699 → 695 with the new question, since `wrapperUse` moved to the survey's module;
`native-source-objects.ts` 1,579 → 1,572 with the new test, since seven rows that read the realm's kernel alone share
`kernelRow`. With #8585 the shared function moved from the conversions' table to `dynamic-construct.ts`, so one module
names both construct functions, and `new` and `Reflect.construct` ask for a held constructor through one arm
(`heldConstructOf`), which were two.

## Review

Findings of the adversarial review of `705290bc34`, which found no wrong answer:

1. Conflict with main in `source-plain-objects.ts` (#8643): merged. `programObjects` only calls the survey.
2. Programs that ran already grew and compiled slower: every constructor read as a value was held, and the call rungs of
   Error and Array pulled in the shared function with all constructions. Fixed by the rule "held only where it can be
   constructed"; the tests look for the shared function in five programs that must not have it and six that must. The rest
   of the growth outside that function was `iterates` forced on and the realm's built-in caller, which any held name brings.
   Both follow the same rule now.
   The project lead then ruled out any cost for a program that ran on main; the second fix is under "What a program pays
   that ran on main".
3. The list below lacked four aborts. Added with their owners.
4. Comments: the header of `dynamic-list-construction.ts` rewrapped, the one of `dyn.construct` corrected. The shared
   function now stands beside #8585's.

## What stays an abort by name

- **RegExp of an unknown pattern where the program names `Symbol`**, called or constructed. `new RegExp(x)` by name is a
  compile-time refusal there for the same reason, a possible `Symbol.match`. Both need that check at run time.
- `Date(…)` without `new` (needs Date.prototype.toString), and `new Date` of a string (needs its parser) or of an object
  that is no Date (`new u({ valueOf() {…} })`, needs ToPrimitive), as by name: #8297 (PR 8379).
- `new u(...list)`, of a source function too: #8337 (PR 8484).
- `new Set("abc")` through a value where the source shows no iterated string: the realm holds no string iterator.
- `Reflect.construct` with a third argument and a built-in target, even the target itself: #8593 (PR 8578). Also of String, Number, Boolean or Object where the
  program holds no other constructor.
- `new` of a bound built-in (`new (Map.bind(null))`), and of a proxy of one.
- A constructor that only a member read reaches (`m.constructor`, `globalThis[name]`), the program holding it nowhere else.
- A primordials `makeSafe` as a whole. Its `new unsafe()`, copies of the descriptors, `freeze` and `new SafeMap(…)` run (as
  node); it ends at `Object.setPrototypeOf(safe.prototype, null)`, whose receiver is a parameter: #8211 (PR 8296).
- A call through a parameter or an element in a program that constructs no unknown callee: #8663.
- Everything here in a program without top-level code whose functions are all declarations: it has no dispatcher, and a
  constructor in it that no `new` reaches must still compile.
- `Function`, whose source text is dynamic code.
