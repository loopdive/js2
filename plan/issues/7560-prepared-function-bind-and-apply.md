---
id: 7560
title: "Prepared path: `Function.prototype.bind` and `apply`"
status: in-progress
sprint: current
created: 2026-11-28
updated: 2026-11-28
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
depends_on: [7557]
related: [7557, 7580, 7354]
assignee: "ttraenkler/ir-lane-a1"
---

# #7560 — Prepared path: `Function.prototype.bind` and `apply`

## Problem

Every test262 program that includes `harness/propertyHelper.js` (about 900 ES5 tests) stops at its lines 31–34:

```js
var __join = Function.prototype.call.bind(Array.prototype.join);
var __push = Function.prototype.call.bind(Array.prototype.push);
var __hasOwnProperty = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
var __propertyIsEnumerable = Function.prototype.call.bind(Object.prototype.propertyIsEnumerable);
```

After #7557 (the base, `claude/7557-function-call` 2310984484) they compile and abort at run time at `bind`: the realm's
built-in caller has no rung for it. `apply` is the same abort, and `call` passes on at most three arguments.

## Implementation Plan

A re-build on #7557's realm model. The old slice (`claude/7354-a1b2`, 088df7d281) gives the plan, the runtime bodies
and the findings; its ladder is rewritten on the rung list.

**One route, extended.** `dynamicBuiltinCall` (`src/ir/program/dynamic-builtin-call.ts`) stays the only body that
answers a built-in reached through a value. It gains rungs, each by identity or by the bound function's own type, and
each only where the source spells the method's name (`ProgramObjects.prototypeMethodNames`):

| rung | answers | algorithm |
| --- | --- | --- |
| an element of an array-like (where `apply` is spelled) | a null callee, which only the list loop passes | Get(this, ToString(index)) |
| a bound function (where `bind` is spelled) | `js.closure.bound(callee)` is its record | Call(target, boundThis, boundArgs ++ args) |
| `call` | identity (`functionMethodTest`) | Call(this, args[0], args[1..]), unchanged from #7557 |
| `apply` | identity | IsCallable(this), then CreateListFromArrayLike(args[1]), then Call |
| `bind` | identity | IsCallable(this), BoundFunctionCreate, `length` and `name` (§20.2.3.2) |

**Call over a list of run-time length.** `js.closure.apply-arguments(callee, this, vector)` is the dispatcher over the
caller's own argument vector (`buildNativeClosureVectorApplyDefinition`, a second instance of the existing vector
apply). Its built-in arm hands the vector straight back to the caller, so `Function.prototype.call.bind(m)` (the target
is `call`) reaches the ladder again. `apply` and a bound function call through it.

**Plan change (measured before the first push of code).** The first plan replaced `call`'s count-picked chain (#7557:
the dispatcher's methods 0 to 3, picked by the vector's length) by this primitive too, which lifts `call`'s
three-argument limit. Measured, that costs every program that spells `call` a second dispatcher: the `assert.js` +
`sta.js` prelude 93,353 → 94,077 B (+724), a one-line `f.call(o, 2)` program +190 B. The cost rule (a program that
never binds or applies pays nothing) outranks the limit, so `call` keeps its #7557 chain byte for byte and its limit
stays. Lifting it is one rung's body (`call` → the vector apply); the price is above.

**Layers.**

| layer | module | change | reuses |
| --- | --- | --- | --- |
| contract | `native-realm-catalog.ts` | `apply` and `bind` join `call` in `NATIVE_PROTOTYPE_METHODS["Function.prototype"]`; each is held where its own name is used, so a program that only calls holds `call` alone | the table, `NATIVE_VALUE_INTRINSICS` (appended) |
| realm holds | `native-realm-requirements.ts` | the per-name rule for Function.prototype | `heldPrototypeMethods` |
| callables | `closure-invocation-callables.ts` (core, runtime), `manifest.ts`, `native-invocation-requirements.ts` | `apply-arguments`, `arguments` (splice), `bind`, `bound`, `argument-list` beside `argument` / `argument-count`: one signature table, one list of the caller's callables | `SIGNATURES` |
| bodies | `builtin-caller-bodies.ts`, `closure-vector-apply-body.ts`, `closure-method-body.ts` | the vector splice, the `$BoundFunction` type (a closure-root subtype holding its record), its make and read, the list loop (it calls the installed caller once per index); the vector apply reads its vector through an operand; the built-in arm's site carries a vector, not locals | the vector apply, the built-in arm |
| backend | `native-invocation.ts` | the caller's callables reserved and filled from the requirements' list (name and signature derived, one `switch` for the bodies), each only where a unit calls it | `fillBuiltinCaller` |
| ladder | `dynamic-builtin-call.ts`, `dynamic-function-methods.ts` (new: the rungs of `call`, `apply`, `bind` and a bound function) | the rungs above | `heldBuiltinRungs`, `builtinMethodChain`, `identityTest`, `unlessUnheldOwnKey`, `typeErrorThen` |
| operations | `dynamic-function-operations.ts` | `new` of a bound function and `x instanceof bound` are the run-time abort (their [[Construct]] / [[HasInstance]] are the target's), only where `bind` is spelled | `boundFunctionTest`, the ladder's own |
| gate | `dynamic-value-kinds.ts` | the caller exists where the source spells any Function.prototype method held by name | `callsBuiltinsThroughValues` |

**Duplicates removed.** `realmCallTest` (the identity test of `call`) becomes `functionMethodTest` over the method's
name, for all three. The built-in arm's vector and the list loop's one-element vector are one `buildArgumentVector`;
the arm's call of the caller and the loop's are one `callerCall`. The backend's two hand-written reservations of the
argument reads (name, signature, fill) become the list every caller callable is reserved from.

**Cost rule.** A program that spells neither `bind` nor `apply` gets no new rung, callable or type. One shared body per
algorithm: the rungs live in the caller, the loop in one runtime function.

**Not in this slice** (each keeps refusing or aborting): the bodies of `Array.prototype.join` / `push` and every other
array method; `Function(…)`; `Function.prototype.toString`; more than three arguments after `thisArg` through `call`;
`new` of a bound function; `instanceof` a bound function; an array literal or an `arguments` object as `apply`'s list
until the base has them as objects (#7579, #7562): the list is read through [[Get]], so it needs no change then.

**Composition with #7562** (`arguments.length`, the count protocol `__argc`, on main): the vector apply sets the count
and the extras from the vector's length (`argumentState` in `closure-vector-apply-body.ts`), the same protocol a
direct method call writes, so a callee reached through `apply` or a bound function reads its actual count; `call`
passes its count through the dispatcher's methods, as on the base.

**Code-quality criterion.** One route (`dynamicBuiltinCall`), no name-gated second dispatcher, no second position
test (`realmReceiverRead` is untouched); one primitive for a call over a list of run-time length; the caller's
callables declared in one table; `src/ir/from-ast.ts` does not grow (17,388); no new IR→runtime, IR→codegen or
backend→IR import edge; every new `src/` file in `scripts/compiler-boundaries.json`.

**Acceptance.** Node agreement with wrong twins for the brief's cases; refusals / aborts for the out-of-scope ones;
never a wrong value, a trap where JS throws, invalid Wasm or an exception out of `compile()`; propertyHelper's lines
31–34 run and its first stop moves to line 35 (`Math.pow`); programs that never bind or apply byte-identical to the
base on the Prepared path and on the ordinary pipeline.

## Progress

(in progress)
