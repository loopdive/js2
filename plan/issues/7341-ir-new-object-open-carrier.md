---
id: 7341
title: "IR: `new Object()` in a script var is the open `$Object` carrier that `{}` already is"
status: done
completed: 2026-12-25
assignee: ttraenkler/senior-dev
sprint: current
created: 2026-11-12
updated: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7340, 7280, 7194, 7335, 7128, 7295, 7273, 7304, 7106]
# 2026-11-14 (PR #7214 review round 2 B1): the dynamic module binding's write admission
# (`moduleBindingWrite`) lives beside the selector's module-binding admission sites; its
# recursion is split out to analysis/carrier-expression.ts (`everyYieldedValue`), leaving +3.
# 2026-11-14 (round 3): +5 in all. A redeclared `var`'s initializer goes through the same
# admission (+2 at its call site); the comment and the tail-arm site were compacted to absorb the rest.
loc-budget-allow:
  - src/ir/select.ts
---

# #7341 — IR: `new Object()` as the open-object carrier

## Problem

Program goal: every ES5 test262 file compiles on `--target standalone` with
zero legacy units ("IR-only"). Census of 2026-11-11 (main `7ce9bc8fbf`; no
`src/` change up to `44774688e1`): 8,591 files compile, 1,505 are IR-only,
7,086 are blocked.

`new Object()` refuses twice in `src/ir/select.ts`:

- the call graph marks it an external call (`buildLocalCallGraph`, "Unknown
  constructor → external"), reported as `external-call(new Object)`;
- `phase1NewExpression` refuses it as `expr-new-ctor-unknown`: `Object` is
  neither a local class nor a known extern class.

132 blocked files carry the label and 146 construct `new Object(…)` in the
test body.

The same value spelled `{}` is admitted. #7280 S1 takes a script
`var o = {}` whose `__mod_o` slot is the dynamic carrier
(`isDynamicHomeOpenCarrier`), builds legacy's open `$Object` with
`__new_plain_object`, and lets every use read the var through the ordinary
dynamic arms. Legacy builds `new Object()` with the same call
(`emitObjectCoercion`, `src/codegen/expressions/calls-guards.ts`), and it
never widens such a var into a struct, which it does for `var o = {}` followed
by `o.p = 1`. So the `new Object()` spelling is the easier of the two for the
IR, and the only one refused.

```js
var object = new Object();     // 34 of the 45 measured files store it in a script var
object.prop = -1;
if (-object.prop !== 1) { … }
```

#7295 looked at this in passing and stopped at "needs a ToObject lowering".
That is true for `new Object(v)`, not for the form without an argument.

## Measurements

Base: `origin/main` `44774688e1`. Method, population (873 files, every blocked
ES5 file whose labels all belong to a stubbed lever), commands and the yield
table of all eleven candidates are in #7340, "Measurements". The rows that
matter here:

| stub | label count | files with the construct | freed alone (strict) | cumulative, greedy order |
|---|---|---|---|---|
| `new String/Number/Boolean` (#7340) | 610 | 734 | 55 (53) | 55 |
| `new Object(…)` (**this issue**) | 132 | 146 | **45** (34) | 102 |
| array literal in a script var | 646 | 638 | 34 (0) | 142 |

The stub admitted `new Object(…)` everywhere and answered a dynamic
`undefined` placeholder. "strict" = zero legacy units; the other 11 are
claimed at selection and withdrawn by from-ast, all on an equality operand.

### The 45 files, by what they need

| slice | files | shape |
|---|---|---|
| S1: no argument, the whole initializer of a script var | 23 | `var o = new Object();` |
| S2: one argument, initializer of a script var | 11 | `new Object(bool)`, `new Object(num)`, `new Object("" + 1)`, `new Object(1, 2, 3)` |
| S3: no argument, operand of `===` / `!==` / `==` / `!=` | 10 | `null === new Object()`, `new Object() != Number.NaN` |
| S3: no argument, receiver of a member read | 1 | `(new Object()).newProperty` |

How the 34 files with a stored object use the var (files): member read 33,
member store 23, `typeof` 11, call argument 9, `==` 9, `===` 1.

### Prototype: S1 and S2 built for real

Built on a second clean export of main, together with #7340's prototype
(`$P/data/prototype.diff`; scratch quality). Scope: the construction is the
whole initializer of, or the right side of a plain `=` to, a script var on
the dynamic home.

| step | files IR-only | pass (`run-test262-paths.mts --standalone`) |
|---|---|---|
| S1 | **23** of 23 | 23 of 23 |
| S1 + S2 (`new Object(<a var or literal of a primitive family>)`) | **28** | 28 of 28 |

- With `isOpenObjectBinding(decl)` added as a condition for the form without
  an argument, all 28 stay IR-only. Legacy's predicate answers `true` for a
  `new Object()` initializer, so #7280's declaration test applies unchanged.
- The six S2 files not gained: `new Object("" + 1)` and
  `new Object((1 === 1) && !(false))` (the selector cannot name the
  argument's family), three with extra arguments (`new Object(1, 2, 3)`), one
  withdrawn by an unrelated from-ast gap (an empty array literal inside the
  argument).
- `built-ins/Object/S15.2.2.1_A4_T1.js` reads `n_obj.constructor` on a
  Boolean wrapper built by `new Object(bool)` and passes.
- A seeded sample of 300 files that are IR-only on main stays IR-only and
  passes as on main (see #7340).

## Implementation Plan

### Mechanism

`new Object()` with no argument, where `Object` is the realm's, is the empty
object literal in another spelling. It takes #7280's admission and #7128's
lowering unchanged:

- **admission**: the one initializer test, `isDynamicHomeOpenCarrier`
  (script `var`, `__mod_` slot on the dynamic carrier, legacy keeps the
  binding open, every `in` of the unit has an own-only key);
- **lowering**: `__new_plain_object`, boxed onto the carrier because the slot
  is the carrier (`emitNewPlainObject`, the two lines of `lowerObjectLiteral`'s
  open-carrier arm);
- **uses**: the dynamic arms that already read a `{}` carrier. None is added.

The legacy object is the same one: both paths call `__new_plain_object`, so a
legacy unit and an IR unit that share the var agree on its store.

### Result typing

| position of `new Object()` | admitted | selector's family | from-ast's value |
|---|---|---|---|
| whole initializer of a script var on the dynamic home (`isDynamicHomeOpenCarrier`) | S1 | the binding's, `dynamic` | `__new_plain_object`, boxed `irDynamic()` |
| operand of an equality (S3) | S3 | `dynamic` (it joins `selectorCarrierValue`) | the same box |
| anything else | refused | | |

from-ast boxes because the position is one of the two rows, the rule #7340
uses, not because a hint happened to be `dynamic`.

### Module placement

- **`src/ir/empty-object-literal.ts`** already owns "an empty object value
  and the binding it initializes". It gains `emptyObjectExpression(expr,
  isAmbient)`: `{}`, or `new Object()` with no argument and an ambient
  `Object`. `emptyObjectLiteralBinding` takes that expression instead of a
  literal.
- **`src/ir/open-object-carrier.ts`** owns the lowering. The open-carrier arm
  of `lowerObjectLiteral` (`emitNewPlainObject`, then the box) becomes one
  exported emitter that both spellings call.
- **`src/ir/select.ts`**: `isDynamicHomeOpenCarrier` accepts the widened
  expression type. `phase1NewExpression` and the call-graph `new` arm each
  get one hook that asks `emptyObjectExpression`.
- **`src/ir/from-ast.ts`**: one hook in `lowerNewExpression`.
- **S2 only**: `new Object(v)` is a row of #7340's
  `src/ir/wrapper-construction.ts`, see below.
- `src/ir/object-statics.ts` and the own-property rows (#7338, #7339) are not
  touched.

### What it reuses

- `isDynamicHomeOpenCarrier`, `isDynamicHomeOpenCarrierDeclaration` and
  `unitInKeysAreOwnOnly` (#7280 S1), unchanged in what they test.
- `irOpenObjectBinding` (`src/codegen/declarations/ir-open-object-binding.ts`),
  legacy's answer, measured `true` for the 28 files.
- `emitNewPlainObject` and the carrier box.
- The ambient-binding test the selector and from-ast already have
  (`selectorSeesAmbientBinding`, `resolver.isAmbientBinding`).
- S2: #7340's table and `emitWrapperConstruction`.

### Duplicates it removes

1. **The open-carrier lowering written twice.** Without this plan the `new`
   arm would repeat `lowerObjectLiteral`'s two lines. They become one emitter
   in `open-object-carrier.ts` with two callers.
2. **Two spellings, one recognizer.** `emptyObjectExpression` is the only
   place that says what an empty object value is. `isPhase1ObjectLiteral`'s
   `properties.length === 0` test and the new `new` hook both call it.
3. **The call-graph arm.** The `new` branch of `buildLocalCallGraph` already
   lists five "this construction is a lowering, not a call edge" cases, each
   repeating the argument walk. The hook is added as a sixth entry of one
   predicate list with a single walk, not as a sixth copy.

### Slices

Gates for every slice, on the 873-file set and the 1,505 files IR-only on
main: the stated gain, **0 lost**, **0 post-claim errors on a gained file**,
**0 gc binary changes**, unchanged pass / fail on every file whose routing
changed.

**S1: no argument, script-var initializer. Gain: 23 files (prototype, 23 of
23 pass).**

- Depends on nothing that is not on main: #7280 S1 landed
  `isDynamicHomeOpenCarrier`. It can start before #7340.
- The declaration form only (`var o = new Object();`), as for `{}`. A later
  `o = new Object()` is not admitted: #7280 has no such arm for `{}` either
  and no measured file needs it.
- Function-local `var o = new Object()` (#7128's local open carrier and
  #4471's inert arm) is not in this slice. No measured file needs it.
- Duplicates 1 to 3 are removed in this slice.

**S2: one primitive argument. Gain: +5 (28, prototype, 28 of 28 pass).**

- Requires #7340 S1 on main (its module and table).
- `new Object(v)` is ToObject(v). The argument's proven family picks the row:
  string, number or boolean builds that wrapper through #7340's emitter. The
  store position and the box are #7340's.
- `new Object(undefined)`, `new Object(null)` and `new Object(void 0)` with a
  literal argument are the form without an argument.
- Refused (`expr-new-object-argument`): an argument whose family is
  `dynamic`, a reference, or unknown. ToObject of such a value needs a
  run-time dispatch, and legacy has it only inline (`emitObjectCoercion`).
  Extracting it into a callable helper is a legacy change of its own, not
  planned here.
- Possible follow-up inside S2, +3 each, not prototyped: an argument
  expression whose family the selector can prove with a wider rule
  (`"" + 1`, a boolean expression), and extra arguments evaluated in order
  and discarded (`new Object(1, 2, 3)`).

**S3: a fresh `new Object()` as an equality operand. Expected gain: +10
(stub, claimed only, not prototyped).**

- The operand is typed the carrier on both sides. A strict equality against
  a primitive is `dyn.eq` strict; against `null` / `undefined` it is the
  existing tag fold; a loose equality needs #7194 (ToPrimitive of the
  object).
- The stub's from-ast withdrew these with "Phase 1 requires matching operand
  types", so the equality lowering must take the boxed operand. If that needs
  more than typing the operand as a carrier, drop S3 and record why.
- The one member-read file (`(new Object()).newProperty`) is not planned.

### Evaluation order

- No argument: nothing to order. Each evaluation makes a new object; never
  hoist the call or share it between two constructions.
- S2: the argument is evaluated once, then the wrapper is built. ToObject of
  a primitive runs no user code.
- The script var's slot is written after the construction, as for `{}`.
- `Object` must be the realm's: an unshadowed ambient binding, and `Object`
  not in the unit's scope.

### Refusal at selection only

from-ast treats a construction the selector did not admit as an invariant
violation. Reasons:

- `expr-new-object-home`: not the initializer of a script var that
  `isDynamicHomeOpenCarrier` accepts (not on the dynamic home, legacy does
  not keep it open, or an `in` of the unit may reach an inherited key).
- `expr-new-object-argument`: an argument S2 does not take, a spread, or
  more than one argument.
- `expr-new-object-position`: any other position (before S3: every equality
  operand).

`expr-new-ctor-unknown` and `external-call(new …)` no longer name `Object`
for an admitted construction.

### JS environment

`isDynamicHomeOpenCarrierDeclaration` requires the `isOpenObjectBinding`
selection option, which only the raw standalone lane supplies
(`irOpenObjectSelectionOption`). gc declines, as it does for `{}` (#7335's
A/B found no changed gc binary). No host import is added.

### Tests to add

`tests/issue-7341.test.ts`, standalone, each case asserting the result and
that the compile has no legacy unit:

- `var o = new Object(); o.p = 1; o.p`, a missing key reads `undefined`,
  `typeof o`, `if (o)`;
- two constructions are distinct objects (`o !== q`), one is itself;
- the var read and written from a top-level function;
- a legacy unit and the IR sharing the var: a function with a construct the
  IR refuses reads `o.p` written by `<module-init>`;
- S2: `new Object(true)`, `new Object(1)`, `new Object("a")` from a script
  var and from a literal, each with `typeof`, `==` against the primitive and
  `!==` against it; `new Object(null)` is a plain object;
- refusals, each asserting the unit stays legacy with the stated reason and
  still passes: a shadowed `Object`, `new Object(x)` with `x` a dynamic
  var, a spread, an `in` with a computed key in the unit, a `let` binding in
  a function, a construction passed straight to a call;
- the existing `tests/issue-7280-module-init-empty-object-carrier.test.ts`
  and `tests/issue-7335-dynamic-home-open-object.test.ts` unchanged.

### Acceptance criteria

Correctness:

- S1 gains the 23 prototype files and S2 the further 5 on the 873-file set. A
  shortfall is explained file by file.
- 0 files lost among the 1,505 files IR-only on main.
- 0 post-claim errors on a gained file.
- Every file whose unit routing changed passes or fails exactly as it does
  legacy-only.
- gc binaries byte-identical on the playground examples and on every third
  file of the 873.
- ES5 is a completed edition: no ES5 row may regress in the merge group.

Code quality:

- One recognizer of an empty object value and one open-carrier emitter in
  `src/ir/`; `lowerObjectLiteral` and the `new` hook call the same emitter.
- No second admission test for the binding: `isDynamicHomeOpenCarrier` is the
  only one, for both spellings.
- The call-graph `new` branch ends with fewer argument-walk copies than it
  has today.
- `select.ts` and `from-ast.ts` each end with a net line change ≤ 0.
- No loc or func budget grant. `check:dead-exports` clean.

## Risks and unverified assumptions

- **Same soundness envelope as `{}`.** #7280 admits the initializer with any
  use of the var, and #7335's review listed what that leaves open: a read of
  an inherited member answers `undefined` (#7304), and a loose equality
  against a number or boolean traps on main today (#7194:
  `var o = {}; if (o == 1) …` is IR-claimed and traps). This plan adds no new
  class of wrong answer, but more files reach those arms. The 28 prototype
  files pass, nine of them with `==` on the var. If the A/B finds a file that
  passes legacy-only and fails here, refuse the initializer for a var with
  that use, for both spellings.
- **gc byte-identity was not measured.** It rests on `isOpenObjectBinding`
  being absent off the standalone lane, as for `{}`.
- **S3 is a stub number.** Its from-ast side was not built.
- **`o = new Object()` after the declaration and function-local bindings were
  not measured** beyond the stub's all-positions count; they are left out.
- **Mixed files** (a legacy function reading the var) were not run. The
  object is the one legacy builds.
- **Census age.** Labels are from main `7ce9bc8fbf`; `src/` is unchanged up to
  the base `44774688e1`. Main has moved since (#7209, #7210, both in
  `select.ts`). Re-run the 28 on the current main before starting.

## Not covered

- Primitive wrappers: #7340.
- `new F()` for a script var or function `F` (15 files alone), arrays in
  script vars (34, routing only), IIFEs (20), object literals with
  properties (7 alone, 55 in combination with function values): measured in
  #7340, each its own lever.
- `Object(v)` called without `new`.
- A run-time ToObject helper shared by legacy and the IR.

## S1 implementation (2026-11-12, revised after review of PR #7214)

S1 is done on branch `claude/7341-ir-new-object`. S2 and S3 remain.

What changed:

- `empty-object-literal.ts` owns the recognizer:
  - `isRealmObjectConstruction(expr, isLibOnlyBinding)` decides that `new Object(…)` reaches the realm's
    `Object`. That requires `isUnshadowedLibBinding` (a script's
    `function Object() {}` merges with the lib declaration, so the checker
    alone answers wrongly), plus no write of the name anywhere in the file
    (`sourceWritesMemberNamed`: `Object = f`, `this.Object = f`), no escaping
    global object and no dynamic code.
  - `isEmptyObjectExpression` answers `{}`, or a zero-argument realm
    construction.
  - It is a type guard. Callers: the call-graph `new` arm and #7335's
    `dynamic-home-open-object.ts`, which no longer tests
    `isObjectLiteralExpression` itself and no longer casts.
  - `emptyObjectBinding` / `EmptyObjectBinding` (formerly
    `emptyObjectLiteralBinding`) take either spelling. `isPhase1ObjectLiteral` keeps its own
    `properties.length === 0` test: its value is already a literal.
- `open-object-carrier.ts`: `emitOpenCarrierObject(builder, home)` is the one
  emitter. Both callers (`lowerObjectLiteral` and the hook in
  `lowerNewExpression`) read the admission. `admittedOpenCarrierHome` returns
  `"binding"` (#7128, raw externref) or `"dynamic-home"` (#7280, boxed) instead
  of a membership bit. So neither spelling trusts the hint any more.
- `select.ts`:
  - `phase1NewExpression` takes a realm construction itself. It checks only the
    argument count (`expr-new-object-argument`, via the shared
    `hasNoConstructorArguments` that `isEmptyObjectExpression` also uses), then
    asks `isDynamicHomeOpenCarrier`. Everything that refuses is
    `expr-new-object-home`.
  - The plan's third reason, `expr-new-object-position`, is not emitted. Its
    test was a copy of `isDynamicHomeOpenCarrier`'s first check; S3 can bring
    it back as the reason of the equality-operand arm.
  - A program-declared or program-written `Object` keeps main's route
    (`expr-new-ctor-unknown`).
- `buildLocalCallGraph`: the five "a construction is a lowering, not a call
  edge" cases plus the new one are one predicate, `isLoweredConstruction`, with
  a single argument walk.
  - Bucket shift: a zero-argument realm `new Object()` is no longer an
    `external-call(new Object)` rejection. When it is not admitted, its unit is
    refused as `expr-new-object-home` instead.
  - The playground corpus (`pnpm run check:ir-fallbacks`) has no
    `new Object()`. Its buckets are unchanged: no unintended, module-level or
    post-claim delta, same deferred counts as main.
  - The test262 shift is in the measurements below.
- #7335's define and own-property arms now serve a `new Object()` var too.
  `Object.defineProperty(o, …)` and `o.hasOwnProperty(k)` are claimed.

### Consumers refused at select (deviation from the plan)

Legacy never widens a `new Object()` var into a struct, so S1 reaches consumers
the `{}` spelling reaches only after an element store. The selector claimed
each of these on main and from-ast then withdrew it. All are now refused at
select. The rules are generic, for any dynamic carrier or any `void`, not just
for `new Object()`.

| shape | main | now |
|---|---|---|
| `o.p++`, `o.p += 1`, `o["p"]++` on a carrier | from-ast: "compound property/element write on dynamic" | `member-compound-dynamic-receiver` (#7212's arm in `isPhase1MutableMemberTarget`) |
| `o == null`, `null != o`, `o.p != null` | from-ast: "bare 'null' in non-reference context" | `expr-carrier-loose-null` (#7212's `compareVerdict`) |
| `switch (o)`, `switch (o.k)` on a carrier | from-ast: "switch disc must lower to i32/f64" | `switch-disc-carrier` (`isPhase1SwitchStatement`) |
| `void o.p !== undefined`, `void o != undefined`, and the step-B mixed shapes below | from-ast: "undefined-compare on f64 not in IR scope" / "matching operand types" / "bare 'null'" | `expr-void-carrier-compare` (the `void` arm, `isPhase1VoidExpression`; `voidCompareUnlowered` in `select-object-statics.ts`) |

On ordinary code these rules only flip claims that main withdrew after the
claim.

The void rule applies only to a carrier operand. The round-1 version refused
every `void e` against `undefined`. On main, a function holding
`void a === undefined` was claimed and then withdrawn, and its callers stayed
IR. Refusing that function at select pushed its callers to legacy as well
(`call-graph-closure`), which changed JS-environment binaries. Non-carrier
operands now keep main's route; test rows `NON_CARRIER_VOID` pin it.

Shared helpers:

- `nullComparedOperand` moved into `analysis/operand-admissibility.ts`, next to
  `nullComparisonFolds`.
- Its users are the planned-closure arm, the generic binary arm and
  `tryFoldNullCompare` in from-ast, which had its own inline copy.

Carrier-read helper (after step B): `readsCarrier` in `select-object-statics.ts`.

- It is #7212's `producesCarrier` over one more leaf set, `openObjectLeaves`:
  the table's carriers plus every #7280 dynamic home (`{}`, `new Object()`;
  legacy's `isOpenObjectBinding` decides the home).
- A plain dynamic script var (`var n; n = 3`) is not an open object, so its
  routing stays main's, as #7212 review K1 requires.
- It keys the member-compound, switch, `void` and loose-null rules. The loose
  null rule is #7212's one arm (`compareVerdict`); this branch's second arm is
  deleted. `readsScriptVarCarrier` and `isDynamicScriptVarRead` are deleted;
  the latter was #7212's `holdsCarrier`.

One sibling test row changed: #7335's "parenthesized loose equality"
(`(o) == null` on a `{}` carrier) is now refused by the loose-null arm before
the own-property probe. Only its expected detail changed.

### Still open

- Found while probing, not caused here and not fixed: `typeof void x` on a
  dynamic script var answers wrong in the IR (same on main).
- #7194 landed on main: `o == 1`, `o == true` and `o == "[object Object]"`
  now answer as JS, so those rows moved from "pending" to the claimed set.

### Step B (done, after PR #7212 landed)

- The six mixed rows are refused at select, never claimed and withdrawn:
  - `switch (o.k + 1)` and `switch ((0, o.k))` by `switch-disc-carrier`, once
    the rule reads the carrier through `producesCarrier`;
  - `void o.p == null`, `void o.p === o.q`, `void o.p !== void 0` and
    `o.p == void 0` by `expr-void-carrier-compare`.
- The `void` rule was measured shape by shape (`[scratch]/shepherd/void-probe.mts`).
  - from-ast has no lowering for: `void <carrier>` against `undefined`,
    another `void`, the carrier, or (loosely) `null`; and any `void` loosely
    against the carrier.
  - It does lower these, which stay claimed: strict compares with `void 0`, a
    number or `null`; `<carrier> == undefined`.
- A non-carrier `void a == null` still fails at build, as on main. It keeps
  main's route (the round-2 rule).
- `objectStaticsArePristine` (`object-integrity.ts`) no longer counts the
  callee of `new Object(…)` as a route to a static. Otherwise every
  `new Object()` file refused #7335's define as `expr-object-static-untrusted`
  once #7212 moved defines into the statics table.

### B1 narrowed to the module's own code (coordinator decision, 2026-11-14)

The full B1 rule cost a unit no other path loses. For
`var o = {}; function g() { o = { p: 2 }; } g();`, refusing `g` at select
dragged `<module-init>` to legacy through the call-graph closure. On main,
`g` withdraws after its claim and `<module-init>` stays IR. The hard rule is
that no unit main lowers on IR may be lost.

So the object-literal refusal in `moduleBindingTakes` now applies only to
an assignment outside every function, in `<module-init>`. There, the unit
the withdrawal would cost is the claimed unit itself, so refusing loses
nothing. The level is derived where the rule lives, from the assignment's
enclosing function; nothing is threaded through callers. This still closes
the review's blocker (`new Object()` and bare `new Object` homes) and main's
module-level `{}` and bare-`var` cases.

Follow-up: a function-body write of an object literal into a dynamic
module binding still fails after the claim, as on main. Fixing it at
select needs the caller's unit not to be dragged by the call-graph
closure. The test rows `FUNCTION_BODY_LITERAL_WRITE` pin main's route.

Re-verified on `869c11fc03` against main `f5249b0062`. The current main
`e6f49362b6` differs only in artifacts.

- **Reviewer's 367 probes:** 0 wrong answers; 0 head-only post-claim
  errors; 0 units lost. Post-claim errors fall from 12 on main to 6: the
  six module-level shapes are removed.
  - `lit:re-in-fn` routes as on main.
  - `np:re-in-fn` keeps `<module-init>` on IR, which main refuses.
- **Census (1,173 files):** 23 gained, 0 lost, 0 units newly legacy, 0
  post-claim errors.
- **gc bytes:** 391/391 identical.
- **Tests:** #7341 59/59.
- **Quality:** the full list passes, 49/49.

### Review (step B) round 1: NOT MET → fixes (2026-11-14)

- **B1 (blocker):** `var o = new Object(); o.p = 1; o = { p: 2 }` claimed
  `<module-init>`, and from-ast then withdrew it ("assignment to module
  binding "o" (dynamic) got object{p:f64}"). The root cause predates this
  branch: main withdraws the same way for `var o = {}`, a bare `var o;`,
  and a function-body write.
  - Fix: `moduleBindingTakes` (`select-object-statics.ts`) refuses an
    object literal assigned to a dynamic module binding, because from-ast
    boxes no struct onto the dynamic slot. Every assignment arm (statement,
    body, tail) goes through it.
  - Rows for five shapes are in the test file.
  - One cost, on a synthetic probe only: `var o = {}; function g() { o = { p: 2 }; } g();`.
    On main, `g` withdraws after its claim and `<module-init>` stays IR. Here
    `g` is refused at select, and the callee-direction call-graph closure
    takes `<module-init>` with it. The 1,173-file census shows no such loss.
- **S1:** the `void`/carrier equality predicate moved from the shared
  `analysis/operand-admissibility.ts` into the selector's carrier module as
  `voidCompareUnlowered`, next to its sibling `compareVerdict`. from-ast
  refuses these compares in three places, not one: the null fold, the
  matching-type check and the undefined compare. So the predicate is the
  selector's mirror of them, not a shared fact.
  - Follow-up: give from-ast one lowering for a `void` compared with the
    carrier, then make the predicate the fact both sides read.
- **S2:** `openObjectLeaves` is one leaf set in the shape of
  `carrierLeaves` and recurses through itself. The redundant `holdsCarrier`
  test is gone.
- **Nits:**
  - the table name is corrected;
  - `hasNoConstructorArguments` is inlined;
  - `new Object(undefined)` and `new Object(null)` are refused
    (`expr-new-object-argument`) as a conservative limit, although they also
    build a fresh object;
  - the #7212 gained-list note is corrected.
- **Re-verified** on `a6619f5995`, which merges main `f5249b0062`, the merged
  S7 chain:
  - Census (1,173 files): 23 gained (the S1 set); 0 lost; 0 units newly
    legacy; 0 post-claim errors on both trees.
  - Reviewer's 367 probes: 0 wrong answers; 0 head-only post-claim errors.
    Post-claim errors fell from 12 on main to 4, removing `lit:eq-null`,
    `lit:eq-void`, `lit:switch`, `lit:reassign-obj`, `lit:void-o`,
    `lit:void-o-loose`, `np:re-in-fn` and `lit:re-in-fn`. One probe,
    `lit:re-in-fn`, lost a unit; this is B1's cost above.
  - gc bytes: 391/391 identical.
  - #7212's 39 gained files are IR-only on head and main.
  - Tests: #7341 58/58, #7340 41/41, #7338 94/94, #7335 + #7280 71/71.

### Review (step B) round 2: NOT MET → fix (2026-11-14)

- **B1 (blocker):** the round-1 refusal read the right-hand side's syntax.
  A struct or vec that reached a dynamic slot another way was still
  claimed and then withdrawn:
  - `o = c ? { p: 2 } : { p: 3 }`;
  - `o = (0, { p: 2 })`;
  - `o = [1, 2]`;
  - `o = q = { p: 2 }`, which failed on the inner write to `q`.

  The same held inside a block, `if`, `for`, `try` and a labelled block:
  24 head-only post-claim cases in the reviewer's 624-case set. The inner
  `q = …` was never judged, because the rule ran only at the four
  statement and tail sites.
- **Fix:** the refusal now depends on what kind of value the right-hand
  side is, not how it is written.
  - **Where it lives:** `moduleBindingWrite` in `select.ts`, beside the
    selector's module-binding admission. It replaces the resolver call
    `(id, value)` at every write site, so nested writes are judged too.
    The sites are:
    - the statics table's `moduleBindingMatches`, which every statement
      and tail arm reads through `moduleBindingTakes`;
    - the tail arm's exact write;
    - the for-update arm (`isPhase1ForUpdateExpr`);
    - the module-extern consumer (`moduleExternConsumerIsProven`).

    In the reviewer's chained case, `o = q = {…}` is now refused at select
    (the probe reports `body-chained-assign`), since the value `o` takes
    is the literal.
  - **What a dynamic binding takes in `<module-init>`:** only a value
    from-ast stores on its carrier:
    - a value already on the carrier (`isCarrierValue`, now exported by
      the statics table);
    - a primitive wrapper, whose construction arm judges the store;
    - a scalar that boxes (`concreteOperandBoxesOntoCarrier`, unchanged);
    - `void` or `undefined`.
  - **How nesting is handled:** `everyYieldedValue` checks every value the
    expression can yield: both arms of a conditional, and the right side of
    a comma or `=`. It is new in `analysis/carrier-expression.ts`, and it
    shares its comma/`=` rule (`yieldsRight`) with `producesCarrier`.
  - **Function bodies** keep main's route, as in round 1.
  - **Old rule removed:** `moduleBindingTakes` is main's again. The
    syntax-based rule is gone from `select-object-statics.ts`.
  - **Size:** `select.ts` grows by 3 lines past its budget. The grant is
    in this file's frontmatter. The recursion was split out to keep the
    growth that small.
  - **One reason changed:** `var o; o = new Object()` is now refused as
    `body-module-assign-incompatible` before the construction arm
    (`expr-new-object-home`). The test row is updated.
- **Zero-loss check:** a new probe set has 108 cases, mostly ones this rule
  touches.
  - Two homes (`new Object()`, `{}`), each written at top level and inside
    `if { { } }`.
  - The values assigned were:
    - a number, a string or a boolean;
    - `null`, `undefined` or `void 0`;
    - another dynamic var, or a call result;
    - `{}`, a function expression, an arrow or `new Object()`;
    - the four failing spellings;
    - a chained number write, conditionals, `-c`, a template, `c + 1`,
      `!c`, `c < 2`, `c && d` or `typeof`.
  - **Every value main claims stays claimed and correct.** These are a
    number, a string, a boolean, `undefined`, `void 0`, a dynamic var, a
    call result, a chained number write, `-c`, `c + 1`, `!`, a comparison,
    a conditional and `typeof`.
  - **Five values main does not claim either** (`{}` home, standalone):
    - `{}`, `null` and `c && d` are refused at select on main;
    - function expressions and arrows fail with `closure-return-type`;
    - `new Object()` fails on the call-graph closure.
  - So those five have no claim to keep, and they stay refused. Results:
    `rv7214b/zm.txt` (main) against `zh2.txt` (head).
- **Tests:** the conditional, comma, array and chained spellings are new
  rows, plus a write inside a labelled `if` block. `CARRIER_WRITES` pins
  ten values that stay claimed.
- **Re-verified** on `601b79ca54` against main `f5249b0062` (the merge
  base):
  - **Reviewer's 624 cases:** 0 head-only post-claim errors (24 before
    this fix), 0 wrong answers, 0 units lost. Cases with post-claim errors:
    140 on main, 56 on head.
  - **Reviewer's 367 probes:** 0 head-only post-claim errors, 0 wrong
    answers, 0 units lost. Post-claim errors: 12 on main, 6 on head.
  - **Zero-loss set (108 cases):** 0 lost, 0 post-claim errors on head
    (10 on main), 0 wrong answers.
  - **Census (1,173 files):** 23 gained (the S1 set), 0 lost, 0 units newly
    legacy, 0 post-claim errors.
  - **gc bytes:** 391/391 identical.
  - **Tests:**
    - #7341: 74/74;
    - #7340: 41/41;
    - #7338 + #7280: 127/127;
    - #7335: 38/38.
  - **Quality:** the full list passes, 49/49.

### Review (step B) round 3: NOT MET → fix (2026-11-14)

- **B1 residual:** a repeated `var` with an initializer, such as
  `var o = new Object(); var o = { a: 1 };` or `var o = [1];`. It was claimed,
  then withdrawn ("proven dynamic binding 'o' initializer has no supported
  carrier"). Main withdraws the same way for `var o = {}` and for
  `var o = 1` redeclared with a literal. The redeclaration's initializer
  writes the first declaration's slot, but `isPhase1VarDeclarationList` judged
  it only with `bindingValueMatches`.
  - Fix: the initializer now also goes through `moduleBindingWrite`, and a
    refusal reads `vardecl-redeclared-write`. This also clears main's own
    post-claim errors for these shapes.
- **Audit of every other way to write a module binding:**

  | Write form | How it is handled |
  | --- | --- |
  | `=` in a statement, tail, for-update or module-extern consumer | Goes through `moduleBindingWrite` (round 2). |
  | `=` in a for-init | Refused at select (`for-init-expr`). |
  | A redeclared `var` with an initializer | Goes through `moduleBindingWrite` (this round). |
  | A redeclared `var` without an initializer | A no-op. |
  | `o++`, `--o`, `o += …`, `o *= …` | Admitted only as number compounds or a string `+=`. Both are scalars, which box. All probes stay claimed and correct. |
  | `for (o in x)` | Cannot write one: the for-in head must be a `var` declaration (`forin-head-not-declaration`), and a module `var` head is refused (`forin-head-module-var`). |
  | `for (… of …)` | Cannot write one: the head must be a `let` or `const` declaration. |
  | `function o() {}` beside `var o = new Object()` / `{}` | The name is then not a dynamic home, and the initializer is refused on both trees. |
  | A catch parameter | Binds a new local, not the module slot. |
  | Destructuring | Not ES5. Module-init destructuring is refused (`vardecl-module-destructuring`). |

  The audit probes are 69 + 18 cases over a `new Object()` home, a `{}` home
  and a number var (`rv7214b/cases/a3.json` and `a4.json`). Results: 0 units
  lost, 0 head-only post-claim errors, 0 wrong answers. Main has 16 cases with
  post-claim errors; head has 0.
- **Should-fix:** `producesCarrier` is now built on `everyYieldedValue`, so
  one walker covers parentheses, both conditional arms, and the right side of
  a comma or `=`. `producesCarrier` adds only its leaf rule, and passes its
  `conditional` hook as the walker's optional third argument.
- **Nit:** `moduleBindingWrite` now takes the caller's scope for its
  `undefined` test. `moduleBindingTakes` and `moduleBindingMatches` pass that
  scope through.
- **Size:** `select.ts` is +5 past its budget. The redeclaration check costs
  +2 at its call site; the grant above is updated.
- **Tests:** 4 new rows in `VALUE_USES` for a redeclared `var` (object
  literal, array literal, inside `try`, over a number var). A new
  `REDECLARED_CARRIER_WRITES` table pins 3 redeclarations that stay claimed.
- **Re-verified** on `eb51fb72f7` against main `f5249b0062`. Every set: 0
  units lost, 0 head-only post-claim errors, 0 wrong answers.

  | Set | Cases | Post-claim, main / head |
  | --- | --- | --- |
  | r3 | 280 | 34 / 2 |
  | c4 | 624 | 140 / 56 |
  | all | 367 | 12 / 6 |
  | z | 108 | 10 / 0 |
  | z2 | 76 | 2 / 2 |

  - The 2 r3 cases left on head (`zzh:fndyn`, `zzd:fndyn`) are a typeIdx
    parity mismatch that main has too.
  - **Census (1,173 files):** 23 gained (the S1 set), 0 lost, 0 units newly
    legacy, 0 post-claim errors.
  - **gc bytes:** 391/391 identical.
  - **Tests:**
    - #7341: 81/81;
    - #7340: 41/41;
    - #7338 + #7335 + #7280: 165/165.
  - **Quality:** the full list passes, 49/49.

### Measurements after merging #7340 (2026-11-14)

Re-run on `833f251579`, which merges main `9745e46d72` with #7340. The
current main `c181f3f3e5` differs only by a baseline refresh, with no
source change. Base: that main, exported.

- **Census** (same tool, flags and 1,173 files): 23 gained, exactly the S1
  set; 0 lost; 0 post-claim errors; no compile-error difference. Routing
  changed only in the 23. 298 of the 300 sample files are IR-only on both
  trees.
- **gc bytes:** 391/391 identical to main.
- **#7212's and #7221's gained files:**
  - #7340's 10 (`grouping/S11.1.6_A3_T{1,2}`,
    `for/12.6.3_2-3-a-ii-{2,4..10}`) are IR-only on head and main alike.
  - #7212's 39 gained files are IR-only on head and main alike. (Corrected
    in review round 1: the 40-file list first checked here was a later
    rewrite by other work, not #7212's gain list.)
- **Tests:** the six R2-S1 rows pass with the rest of
  `tests/issue-7341-new-object-open-carrier.test.ts` (53/53). The #7338,
  #7340 and #7335 files pass too (94, 41, 38).
- **Quality:** the full list passes, 49/49, including the LOC and function
  budgets against current main.

### Measurements after step B

Base: `origin/main` `5b1f4794bb` (with #7212), exported into the scratchpad.
Head: this branch at `27c915dfcc`, exported. Same census tool, flags and
1,173-file population as below.

- **Census:** 23 gained, exactly the 23 S1 prototype files; 0 lost; 0
  post-claim errors on both trees; no compile-error difference.
  - Routing changed only in the 23 gained files.
  - 298 of the 300 sample files are IR-only on both trees.
- **Refusal labels:**
  - `expr-new-object-argument`: 16;
  - `expr-new-object-home`: 14;
  - `expr-void-carrier-compare`: the same three files as before
    (`language/expressions/void/S11.4.2_A4_T1..3`). They are legacy on both
    trees.
- **gc bytes:** 391/391 identical to main (13 playground examples + 378
  test262 files).

### Measurements (re-run after the review fixes)

Base: `origin/main` `34ce67984a`, exported into the scratchpad. Head: this
branch after merging that main. Census tool: `scratchpad/os7338/census.mts`,
standalone, with `JS2WASM_IR_SHAPE_DIAG=1 JS2WASM_IR_MODULE_INIT_ALL_REJECTS=1`.

- **Population:** the 873-file set plus the seeded 300-file IR-only sample,
  1,173 files.
- **Census result:**
  - **23 gained**, exactly the 23 S1 prototype files. **0 lost**.
  - **0 post-claim errors** on both trees, and no compile-error difference.
  - Routing changed only in the 23 gained files. After the final size cuts
    (no loc or func grant: `select.ts` is 2 lines under main) the head census
    was re-run and routed every file identically. It was re-run once more
    after review round 2 (void rule scoped to carrier operands): same result.
  - 298 of the 300 sample files are IR-only on both trees.
- **Refusal labels (test262 census):**
  - Units refused around `new Object` now name the arm: 16 are
    `expr-new-object-argument` and 14 are `expr-new-object-home`.
  - On main the same units carried other labels, `expr-new-ctor-unknown`
    among them.
  - The `external-call` code count is unchanged (215 on both trees). With
    `MODULE_INIT_ALL_REJECTS`, the shape label is reported first.
  - The void rule (carrier operands only) labels 3 files
    (`language/expressions/void/S11.4.2_A4_T1..3`, a `void` of a dynamic
    script var). All three are legacy on both trees.
- **Gains from routing #7335's arms through the recognizer:** none in this
  population. No file in it needs them.
- **Verdicts:** `scripts/run-test262-paths.mts --standalone` over the 23 gained
  files plus the 300-file sample gives identical results on both trees: 321
  pass, 2 fail. All 23 gained files pass. The 2 failures are eval tests
  (`language/line-terminators/S7.3_A7_T5.js`, `_T6.js`) that need the QuickJS
  provider, which is not built in this container.
- **JS environment (default target), byte-identical:**
  - 391 of 391 binaries match. The inputs were the 13 playground examples,
    every third file of the 873, the 45 `new Object` files, the 42 sources of
    `tests/issue-7341-new-object-open-carrier.test.ts` and 16 switch / void
    probes.
  - The PR #7214 review cases match too, 276 of 276. These are rounds 1 and 2,
    including the three non-carrier `void` repros of round 2. No unit that main
    claims is lost in those cases.

## S2 — implementation notes (2026-11-15, branch `claude/7340-7341-s2-construction-args`)

### What was built (one PR with the other issue's S2: #7340 S2 + #7341 S2)

- **One table, one answer.** `constructedRow` (`src/ir/wrapper-construction.ts`) says which row a
  stored construction builds, or refuses it:
  - the selector asks it over the family it proves for the argument
    (`obviousSelectorValueFamily`, else `provenIrFamily`);
  - from-ast asks it over the family it lowered.
  - The answer:
    - **No argument:** the row's own empty value (`""`, `+0`, `false`).
    - **One argument of the row's family:** as in S1.
    - **One argument of a family the row converts:** the one table `CONVERTED_FAMILIES`. String takes
      a number or a boolean (ToString, through `lowerPrimitiveToString`); Number takes a string
      (ToNumber, the boxed string through `dyn.to_number`).
    - **`new Object(v)` with a primitive argument:** the argument's family picks the row (ToObject).
      `new Object()` stays #7341 S1's empty object.
  - Refused at select (`expr-new-wrapper-argument`): `null`, `undefined`, an object, an array, a
    function, two or more arguments, a spread, and a family the row does not convert.
- **No per-constructor arm.** `wrapperConstruction` recognizes `new Object(v)` beside the three rows
  (its `row` is `undefined` until the argument picks one). S1's use screen, realm check and lane run
  unchanged, keyed on the constructed row. The call graph treats every construction the one recognizer
  names as a lowering.
- **Position.** The store position only. The ToPrimitive-operand position keeps main's own-family rule.
- **Sizes:** `select.ts` 0 net past its budget; no LOC or function grant.

### Argument forms measured before building (census of 2026-11-14 carriers, re-run on main)

The population is the 776 blocked ES5 files that carry a construction label. Store position only. "Alone" =
files whose every reason is a construction label: the upper bound of what an argument rule can free.

| constructor | argument form | constructions | files | alone |
| --- | --- | --- | --- | --- |
| String | own-family literal (S1) | 265 | 226 | 13 |
| String | none | 35 | 33 | 6 |
| String | number literal (incl. `NaN`) | 17 | 10 | 5 |
| String | boolean literal | 1 | 1 | 1 |
| String | object / array / function / call / undefined / other identifier | 8 | 8 | 2 |
| Number | own-family literal (S1) | 180 | 136 | 8 |
| Number | none | 10 | 9 | 3 |
| Number | string literal | 5 | 5 | 5 |
| Number | `NaN` / `Number.X` | 6 | 6 | 1 |
| Boolean | own-family literal (S1) | 169 | 115 | 5 |
| Boolean | none | 26 | 24 | 3 |
| Object | none (S1) | 91 | 62 | 1 |
| Object | boolean / number / string literal | 22 | 22 | 0 |
| Object | `null` / `undefined` | 9 | 9 | 0 |
| Object | identifier of a boolean / number script var, `NaN` var | 5 | 5 | 5 |
| Object | `2 * 3`, `"" + 1`, `a && b` | 3 | 3 | 3 |
| Object | three arguments | 3 | 3 | 3 |

Dropped because they gain nothing (0 alone files):
- Boolean of another family, and Number of a boolean;
- `null` / `undefined` arguments;
- objects (whose ToPrimitive would run user code), and calls.

Not built, although files carry them:
- three arguments to `Object`: 3 files, all blocked by the realm check anyway;
- `"" + 1`, `a && b`: the selector proves no family for them.

### Measured

Head `397cbcf677` (merged with main `1cfba59ca8`, which includes #7239/#7345) against that main;
the pre-merge round (`559af2e529` against `7996e61a23`) gave the same numbers.

- **Census**, 1,076 files (the 776 carriers plus 300 seeded IR-only files):

  | measure | result |
  | --- | --- |
  | gained IR-only | **2**: `expressions/grouping/S11.1.6_A3_T3` (`new Number("1")`), `statements/for/12.6.3_2-3-a-ii-3` (`new Number(NaN)`) |
  | lost | 0 |
  | units newly legacy | 0 |
  | new compile errors | 0 |
  | post-claim errors | 1 on main, 1 on head (none new) |
  | routing-changed files | 2 (0 of the control) |

- **Why so few.** Of the 62 store-form files a construction label alone blocks, after S2:
  - 34 stop at S1's use screen (`expr-new-wrapper-use`). These are member reads (`.constructor`,
    `.length`, `.toString`), element reads, a reference before the store (the `++`/`--` files), and
    `Object.defineProperty` arguments.
  - 25 stop at S1's realm check (`expr-new-wrapper-realm`). These are the `S15.2.2.1_*` and
    `S15.5.2.1_*` files, which also read `.constructor`.

  Neither rule is S2's to loosen: the S1 reviews established both. The plans' +11 / +5 came from
  prototypes without them.
- **Verdicts** of the 2 routing-changed files: pass on both trees.
- **JS-environment bytes:** 500/500 identical. The set is the 2 changed files, 300 seeded carriers,
  and 200 compiled files without `new`.
- **Bare-program matrix**, 912 cells (`genmatrix.mjs`). Each cell checks its own value against
  node's:
  - **Admitted forms:** 24 constructions × 23 uses, 552 cells. 231 cells have `<module-init>` claimed
    (0 on main). 0 of them are wrong, and 0 have a post-claim error.
  - **Refused forms:** 16 constructions, 360 cells. 0 claimed, 0 post-claim.
  - 4 cells answer wrong on both trees; all 4 are unclaimed (legacy).
- **The reviewers' earlier probe sets:**
  - wrappers (`rv7221` `w*.json`, 222 unique): 0 units lost, 0 head-only post-claim, 0 wrong;
  - `new Object` (`rv7214b/cases`, 1,450 unique): 0 / 0 / 0.
- **Tests:**
  - `issue-7340` + `issue-7341`, with the S2 rows: all pass;
  - #4208 ×3, #7144, lever SR, #7280, #7335: 5 failures, the same 5 that fail on main (#4208's loose
    equality import list; four #7144 operand-family rows).

### Differences from the plan (S2)

1. **Gain: 0 `new Object` files of the plan's +5.** The S2 files (`Object/S15.2.2.1_A3`–`A6`) are
   blocked by #7340 S1's realm check and member-read screen (they read `.constructor`). The two gained
   files are #7340's.
2. **`new Object(null)` / `new Object(undefined)` / `new Object(void 0)` are refused**
   (`expr-new-wrapper-argument`), not built as the empty object. They gain 0 files.
3. **Refusal labels:**
   - A refused `new Object(v)` in store position now reads `expr-new-wrapper-argument` / `-realm` /
     `-use` (the wrapper table's).
   - Outside store position it keeps `expr-new-object-argument`.
4. **Three arguments are refused.** The plan's "extra arguments evaluated and discarded" follow-up is not
   built: its 3 files are realm-refused anyway.

S3 is not started; the issue stays `in-progress`.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `04169c0eb0` (2026-11-15); 2 of the 2 test262 files it names pass in the standalone baseline of 2026-12-25.
