---
id: 7560
title: "Prepared path: `Function.prototype.bind` and `apply`"
status: done
sprint: current
created: 2026-11-28
updated: 2026-11-29
completed: 2026-11-28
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

## Result (2026-11-28)

Branch `claude/7560-bind-apply`, base `claude/7557-function-call` 2310984484.

**How `bind` and `apply` sit on the one route.** `dynamicBuiltinCall` (`src/ir/program/dynamic-builtin-call.ts`) is
still the caller's whole body: it reads the vector's first elements and tests `functionMethodRungs`
(`src/ir/program/dynamic-function-methods.ts`), then `heldBuiltinRungs`. The new rungs:

- `bind` (`bind`): IsCallable(this), then `js.closure.bind` makes a `$BoundFunction` (a closure-root subtype without a
  funcref, holding `[target, boundThis, ...boundArgs]`), whose `length` and `name` (`boundLength`, `boundName`) the
  realm seeds through `js.object.init-function`. To the kernel it is a function object like a source closure: its own
  bag, Function.prototype above it.
- a bound function (`boundCall`): no dispatch arm runs it, so its call reaches the caller, which reads its record
  (`boundFunctionTest`, `js.closure.bound`) and calls the target over the spliced vector.
- `apply` (`apply`): IsCallable(this) first, then the list by the kinds of `argArray`, then the call. An object's list
  is `js.closure.argument-list(argArray, ToLength(Get(argArray, "length")))`: one runtime loop
  (`buildArgumentListDefinition`) that calls the installed caller once per index with a null callee, which the ladder
  answers as Get(this, ToString(index)) (`listElementTest`). So the loop is Wasm and the algorithm is the program's.
- `dynamicConstruct` and `dynamicInstanceOf` (`dynamic-function-operations.ts`) abort for a bound function, by the
  same `boundFunctionTest`, only where the source spells `bind`.

**What works** (each agrees with node in a fresh realm, with a wrong twin that throws;
`tests/issue-7560-bind.test.ts`, `tests/issue-7560-apply.test.ts`):

- `bind`: the bound `this` and arguments with fewer and more call arguments (`f.bind({ v: 7 }, 1)(2, 3)`); `typeof`,
  `length` (max(0, target's − bound), from the target's own `length`, also 5.7, "3", NaN, ±Infinity), `name`
  ("bound f", "bound " for a non-string), identity (`f.bind() !== f.bind()`), `instanceof Function`, no own
  `prototype`; chains (`b1.bind(…)`); targets: source functions, declarations, closures (one whose
  captured variable is mutated aborts when called, as its `c.call(…)` does on the base), held statics
  (`Object.defineProperty.bind(null)`), held methods, `call` itself (`Function.prototype.call.bind(m)(recv, a)`),
  `apply`, a realm constructor through an alias (its bound call aborts); a strict target sees the bound `this` as
  given; a bound function as a
  method, a getter, a callback, a `valueOf`; `bound.call` / `bound.apply` ignore their `thisArg`; writes to
  Function.prototype and the root are seen through it; a receiver that is not callable throws a TypeError.
- `apply`: an absent, `undefined` or `null` list; array-likes with holes, without `length`, with more elements than
  parameters (`f.apply(o, { length: 7, 0: 1, … })`); the length read once and the elements in order through their
  getters; ToLength ("abc", `true`, "1", −5, 1.99, an object's `valueOf`); a realm array, a function,
  Function.prototype, an error and a Number object as the list; an inherited index; a primitive list throws a
  TypeError; a receiver that is not callable throws before the list is read; held built-ins through `apply`;
  `call.apply`, `apply.call`, `apply.apply`, `bind.apply`, `apply.bind`.
- A program-written `bind` or `apply` is the program's (replaced on Function.prototype, an own property, through an
  alias, as a method of another name, through `defineProperty`): the call goes by identity.
- Without a source function: a bound built-in, a built-in through `apply`.

**What refuses or aborts** (rows of the two test files, or probes):

| case | outcome |
| --- | --- |
| `new` of a bound function; `x instanceof bound` | run-time abort ([[Construct]] / [[HasInstance]] are the target's) |
| `__join(a, ",")`, `__push(a, v)` (the bound `Array.prototype.join` / `push`) | bind runs; the call reaches the method by identity and aborts at its missing body |
| more than three arguments after `thisArg` through `call`, also `Function.prototype.call.bind(f)(recv, 1, 2, 3, 4)` | run-time abort, as on the base |
| a sloppy target or callee given `undefined`, `null` or a primitive as `this` | run-time abort, as on the base |
| a non-empty String object as `apply`'s list; a list of more than 10,000 elements | run-time abort |
| an array literal or an `arguments` object as the list | refuses / aborts on this base (no array literal, no `arguments`); nothing here waits for them: the list is read through [[Get]] |
| ToString of a bound function | run-time abort (as for any function) |
| `(function () {}).bind()`, `f.bind` on a local typed as a closure; `Function.bind(null)` | refuses (front-end limits of the base) |
| `new f.bind()` by name | run-time abort, as `new f.call()` on the base (`new` of `bind` / `apply` through an alias throws the TypeError) |
| a program that names `Symbol` in a function and spells `apply` | refuses (the length's ToPrimitive, `ordinaryToPrimitive`'s rule; no ES5 harness file names `Symbol`) |
| `bound.arguments` | run-time abort (`bound.caller` is the TypeError since the merge onto #7557, below) |

**Cost.** A program that spells neither `bind` nor `apply` is byte-identical to the base: eight Prepared programs
(a function and `new Number`, `valueOf`, `new Object`, `new Error`, closures, `f.call(o, 2)`, a held
`hasOwnProperty` through `call`, the `assert.js` + `sta.js` prelude 93,353 B) have the base's sha256. The ordinary
pipeline: 60 binaries (30 programs, two targets) identical. The prelude plus propertyHelper's lines 31–34:
154,270 → 157,714 B (+3,444: the second dispatcher, the splice, the bound type and its two functions, the two
rungs). Median compile of 3 (load 4): prelude 8.0 s → 7.0 s (same bytes: noise); prelude plus the four lines
19.5 s → 20.5 s.

**Measured** (base 2310984484 → head).

- propertyHelper.js's lines 31–34 after the prelude, each alone and all four with
  `__hasOwnProperty(o, "x")` / `__propertyIsEnumerable(o, "x")` asserted: base aborts at `bind`; head runs. The whole
  file: both stop at line 35 at compile time (`math.pow needs callable provider materialization`), which hides the
  run-time abort on the base; with `Math.pow(2, 32)` written as its value the base aborts and the head runs the
  file's whole module-init (185,195 B).
- The 12 `Object/defineProperty` tests that include the harness: the same first stops on base and head, all at
  compile time (11 `dyn.publish_argc`, #7562's; 1 `null` under an f64 hint). None reaches `bind` until #7562 is on
  the base.
- Probes against node in a fresh realm: 135 (91 right with failing twins, 11 refused, 33 aborted), 0 wrong, 0
  invalid, 0 exceptions out of `compile()`.
- test262, base → head: `built-ins/Function/prototype/bind/` (100 files) 0 → 37 pass;
  `…/apply/` (48 files) 0 → 2 pass; the 87-row sample 21 → 22 pass. No pass lost. Five newly passing files with
  their last assertion flipped all fail. What still stops the two directories: `eval` (31), `this` outside a
  method (18), `Function(…)` (9), `$262` (6), `arguments.length` (6).
- Test files, each alone: `issue-7560-bind` 23, `issue-7560-apply` 16, `issue-7557-function-call` 38,
  `issue-7354-f1-function-kind` 12, `issue-7354-f1b-function-objects` 9, `issue-7354-p1-method-values` 19,
  `issue-7354-m-prototype-premise` 13, `issue-7354-t2-typeof-standard-globals` 15, `issue-7580-object-statics` 32,
  `issue-7352-arrays` 28: all pass. Two #3518 files that pin the catalog's rows
  (`issue-3518-native-realm-requirements`, 1 row; `issue-3518-native-object-realm-declarations`, all rows on a
  missing `toLocaleString` literal) fail on rows the earlier slices added; they are not touched here.
- `src/ir/from-ast.ts` 17,388 lines, unchanged. Source diff: 16 files, +943 / −199. No split.
- Gates pass on the stack base; the boundaries inventory against the base exits 0. With
  `LOC_GATE_BASE=origin/main` the LOC and function gates fail only in files this branch does not touch
  (`src/codegen/*`, `src/ir/select.ts`, `src/ir/from-ast.ts`'s functions): main moved.

**Old tests changed.** #7557's abort row for propertyHelper's line 31 and its two refusal rows for a read of
`apply` / `bind` are agreements in the new files; F1's and F1b's refusal of a Function.prototype key the realm lacks
reads `toString`.

**Caught while building.**

- The first plan's one call primitive cost every `call`-spelling program a second dispatcher (plan change above).
- The realm held a prototype's methods as a group, so a program that only calls would have held `apply` and `bind`
  too; Function.prototype's are held one by one (`SINGLY_HELD_PROTOTYPE_METHODS`).
- Reserving the caller's functions after its install moved two function indices in every `call`-spelling program
  (same size, other bytes); the order of the base is kept.
- `apply`'s list first aborted for the root and Function.prototype as well (`unlessUnheldOwnKey`); a read of
  `length` and of indices needs only the String-object guard (`unlessStringObject`).
- `new` of a bound function would have thrown "not a constructor" and `x instanceof bound` "non-object prototype"
  (node constructs and tests the target): both abort.

**Not done here.** `call` with more than three arguments (the price is in the plan change); [[Construct]] and
[[HasInstance]] of a bound function; a member access on a closure-typed local (`(function () {}).bind()`), the
front end's limit #7557 names.

## Review r1 (2026-11-28, on 1fc9901119 against 2310984484): MET

Fresh-context adversarial review. About 142 programs compared with node in a fresh realm: 110 agreements, each with a
failing wrong twin; 9 refusals; 23 run-time aborts, all documented or present on the base; 0 wrong values, 0 invalid
modules, 0 compile exceptions. Seven Prepared programs without `bind` / `apply`, including the `assert.js` + `sta.js`
prelude, and eight ordinary-pipeline binaries were byte-identical to the base; `apply` grows 233 B per extra site,
`bind` 159 B. Both test files pass alone; the two #3518 catalog files fail identically on the base. Typecheck,
dead-exports, ir-layering, import-cycles, budgets and boundaries pass. Seven non-blocking notes, none requiring a
change before merge; what became of each is in the next section.

## Onto #7557 fe07febe12 (2026-11-29)

#7557 was rebuilt on main with logic changes (one rung table, derived `heldNonConstructors`, named abort reasons, the
tag fold's `call` not counted, three modules split out). This branch is merged onto it (merge 086dd4b1c0).

**Conflicts and their resolution.**

| file | resolution |
| --- | --- |
| `dynamic-builtin-call.ts` (`dynamicBuiltinCall`, `heldNonConstructors`) | #7557's structure. Its `callTest` special case and its `methodValues.has("call") ? [FUNCTION_CALL_ID]` are gone: `call`, `apply`, `bind`, a bound function and the list element are rungs (`functionMethodRungs(program)`, `dynamic-function-methods.ts`) of the same shape as `heldBuiltinRungs`' (`name`, `ids`, `test`), tested first in the one ladder. `heldNonConstructors` is the ids of those the source reads as values (`heldAsValue`, so behind `methodValues`) plus `valueRungs`': no second id list. |
| `dynamic-builtin-methods.ts` | #7557's file (the tag fold, the own-key guards and the old `heldNonConstructors` left it), plus `functionMethodTest`, `boundFunctionTest`, `bindsFunctions`. `realmCallTest` and `FUNCTION_CALL_ID` are removed: the tag fold (`dynamic-object-tag-call.ts`) tests `call` through `functionMethodTest`. `unlessStringObject` is exported from #7557's `own-property-guards.ts`; this branch's copy is gone. |
| `dynamic-function-operations.ts` (`dynamicConstruct`, `dynamicInstanceOf`) | #7557's `b.nonConstructors` and `b.holds`, with the bound-function test before them; both aborts name their reason. |
| `closure-invocation-callables.ts` (core, runtime) | #7557's `FIXED_KINDS` / `FIXED` tables with this branch's five kinds added; `builtinCallerCallableSignature` reads `FIXED`. |
| `compiler-boundaries.json` | both sides' rows. |
| `tests/issue-7557-function-call.test.ts` | #7557's file without its abort row for propertyHelper's line 31 and its two refusal rows for a read of `apply` / `bind` (agreements in this issue's files). |

Not conflicts, but changed by the merge: every abort of this branch names its reason (`call` with more than three
arguments keeps #7557's text); a rung reads the callee from its call (`BuiltinCall.callee`); the caller's call carries
`radix`. `js.object.init-function` gained a fifth operand on main (#7489, whether the function owns `caller`): a bound
function passes `false`, so `bound.caller` is now Function.prototype's accessor's TypeError, as in node (it aborted).
The two test files pass `abortsAtRunTime`'s reason parameter (`undefined`).

**Bytes** (Prepared, runner options, standalone; #7557 = fe07febe12; sha256 compared).

| program | #7557 | here |
| --- | --- | --- |
| `" a ".trim()` by name | 48,645 | identical |
| `Object.prototype.toString.call(v)` (the tag fold) | 24,585 | identical |
| `new F` and three wrappers | 37,401 | identical |
| `g instanceof E`, `g` a closure from a factory, `Object` held | 29,609 | identical |
| `f.call(o, 2)` | 46,105 | identical |
| `Object.prototype.hasOwnProperty.call(o, "x")` | 52,729 | identical |
| `o.h = Object.prototype.hasOwnProperty; o.h("x")` | 52,514 | 52,457 (−57) |
| `assert.js` + `sta.js` + one assertion | 91,959 | identical |
| the prelude + propertyHelper's lines 27 and 35 | 95,851 | identical |

The one difference is a function less: #7557 reserves `__builtin_argument` and `__builtin_argument_count` together
where either is called; here each caller callable is reserved where a unit calls it, and that program (no `call`
spelled) never reads the count. The harness prelude spells neither `bind` nor `apply` and does not grow. Ordinary
pipeline: four programs (one using `bind`, `apply` and `call`) on `gc` and `standalone`, eight binaries, identical.
No fold answers `apply` or `bind` by name on this path: the only fold is the object tag's `call`, whose names the
source walk skips whatever follows; `Object.prototype.toString.apply(v)` is a real `apply` (50,161 B).
A one-site `f.apply(o, list)` is 48,130 B, `f.bind(o)(2)` 47,427 B.

**propertyHelper.js, lines 27–35** (after `assert.js` + `sta.js`, each line alone with an assertion on what it binds;
a failing assertion ends the program).

| line | #7557 | here |
| --- | --- | --- |
| 27 `Array.isArray`, 28 `Object.defineProperty`, 29 `getOwnPropertyDescriptor`, 30 `getOwnPropertyNames` | run | run |
| 31 `__join`, 32 `__push` | abort at `bind` | the binding runs; a call of it aborts (`Array.prototype.join` / `push` have no body) |
| 33 `__hasOwnProperty`, 34 `__propertyIsEnumerable` | abort at `bind` | run and answer |
| 35 `Math.pow(2, 32) - 1` | runs alone | runs alone |
| 27–34 together | abort at `bind` | run |

The next stop is line 35 at compile time, on both: `identifier "Math" is not in scope` once the program reads a
static of `Object` as a value (line 28 with line 35 is enough; lines 27 or 33 with 35 run). So the whole file still
refuses, for a reason outside this issue.

**The review's notes.**

| note | outcome |
| --- | --- |
| 1 the #7557 test's pointer to a file that does not exist | fixed |
| 2 the catalog's doc said "that prototype's all" | doc fixed. `SINGLY_HELD_PROTOTYPE_METHODS` stays: carrying the policy in `NATIVE_PROTOTYPE_METHODS` changes the table's shape for every reader and for the #3518 files that pin it |
| 3 `BOUND_FUNCTION_CALLABLES` beside the callable table | left: the alternative is a flag on every row of `FIXED` for two rows |
| 4 the null callee as the list loop's element read | left: a separate entry is a second installed closure in every `apply`-spelling program |
| 5 two gating shapes on one ladder | fixed by the merge: `functionMethodRungs` returns named rungs and the consumer filters |
| 6 `call`'s count-picked chain beside the vector loop | left (the cost rule); a follow-up issue is the lead's to allocate |
| 7 closures as targets without the mutated-capture abort | fixed in "What works" |

**Measured on this head.**

- Probes against node in a fresh realm around what the merge touched (bind with and without bound arguments, extra
  call arguments, `new` / `instanceof` of a bound function, `apply` with an array-like, `null`, `undefined`, a
  primitive, a function, a realm array, `call.bind(method)` on receivers of each kind for four methods, `bind` /
  `apply` / `call` replaced before and after the site, each read as a value under another name, `new` of each, the
  radix through `apply` and `bind`, a bound function's own keys and `caller`): 38 programs, 32 right with failing
  twins, 5 aborted (`new` and `instanceof` of a bound function, `__hasOwnProperty(null, k)` inside a function,
  `new f.bind()` by name, ToString of a bound function), 1 refused (an array literal as the list), 0 wrong, 0 invalid,
  0 compile exceptions.
- `tests/issue-7560-bind.test.ts` 23, `tests/issue-7560-apply.test.ts` 16, `tests/issue-7557-function-call.test.ts` 47
  (its 50 less the three rows above): all pass.
- Typecheck, LOC, function, coercion, oracle, dead-exports, import-cycles and ir-layering gates pass; the boundaries
  inventory against main exits 0. With `LOC_GATE_BASE` at main's tip the LOC and function gates fail only in
  `src/codegen/statements/*`, `src/codegen/statements.ts`, `src/codegen/context/types.ts` and `src/codegen/index.ts`,
  which this branch does not touch.
- `src/ir/from-ast.ts`: 17,044 lines, as on #7557.
