---
id: 7339
title: "IR: `x.hasOwnProperty(k)` / `x.propertyIsEnumerable(k)` on any dynamic module binding, as rows of the object-statics table"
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
depends_on: [7338]
related: [7335, 7280, 7128, 7190, 7106]
loc-budget-allow:
  # 2026-11-13 (#7339 S1), +1 each: the import of `OwnPropertyTest` (`ir/nodes.ts`), which names the two method names
  # of `dyn.own_property` once and replaces the literal union these files repeated.
  - src/ir/builder.ts
  - src/ir/integration.ts
  # 2026-11-15 (#7339 review rounds 3-4): the test row is a fallback arm beside main's #7335 arm, which stays
  # byte-for-byte. from-ast (+35): the test plan's lowering branch; the plan's realm, split out so the lowering and
  # the territory invariant share it; the invariant throw when a test in the row's territory is planned by neither
  # arm (round 4: it turns a disagreement between from-ast's inputs and the selector's into a loud error); the
  # `expressionProducesDynamic` answer. select.ts (+6): the row's call at main's `expr-module-scalar-method` refusal,
  # written so `isPhase1Expr` does not grow, the value rules shared with the statics arm, and two selector state
  # fields. module-bindings.ts (+9): `makeIrPrimitiveExpressionClassifier` returns one classifier per checker, so
  # every site (the selector's options, from-ast's three) shares it instead of from-ast keeping a second cache.
  - src/ir/from-ast.ts
  - src/ir/select.ts
  - src/ir/module-bindings.ts
---

# #7339 — IR: own-property method calls on dynamic module bindings

## Problem

Program goal: every ES5 test262 file compiles on `--target standalone` with
zero legacy units ("IR-only": no function or module-init falls back to the
direct AST compiler). Census of 2026-11-11 (main `7ce9bc8fbf`): 8,591 files
compile, 1,505 are IR-only. #7338 S1+S2 adds 38.

`x.hasOwnProperty(k)` on a script `var` is the fourth most frequent refusal
label: `expr-module-scalar-method(.hasOwnProperty)`, 702 files on main, about
709 on the #7338 head. 1,036 blocked files contain an own-property call in the
test body.

### Why the call refuses today (`src/ir/select.ts`, member-call arm)

The lowering exists: `dyn.own_property` calls the native `__hasOwnProperty` /
`__propertyIsEnumerable` (#7106 S1g). Only the admission is narrow.
`admitDynamicHomeOwnPropertyCall` (#7335, `src/ir/dynamic-home-open-object.ts`)
admits the call when the receiver is an identifier naming a script
`var o = {}` whose **every** reference passes an allow-list (`isServedUse`).
The list has no entry for:

- an operand of `Object.getOwnPropertyDescriptor(o, k)` or of a
  `defineProperty` whose descriptor is not a literal (#7338 did not widen the
  list, see its "Differences from the plan" item 6);
- any receiver that is not `var o = {}`: the result of `Object.create(…)` or
  `Object.getOwnPropertyDescriptor(…)` held in a script var
  (`desc.hasOwnProperty("value")`), a built-in constructor
  (`Number.hasOwnProperty("MAX_VALUE")`).

Everything else falls to `expressionTouchesScalarModuleBinding` and is refused
as `expr-module-scalar-method`.

The allow-list exists for one reason: the native test ignores an own
`hasOwnProperty` a program installed, so the call is only correct when no
object can carry one. #7335 proves that per binding. This issue proves it per
file, which covers every receiver at once.

## Measurements

Base: the #7338 head `0ee4c49855` (main `44774688e1` merged in), extracted
with `git archive` into a scratch tree. Standalone, original harness,
`JS2WASM_IR_SHAPE_DIAG=1 JS2WASM_IR_MODULE_INIT_ALL_REJECTS=1`. 2026-11-12.

Population: all 1,392 blocked files (main census) whose test body has an
own-property call (1,036) or that carry
`vardecl-module-storage-unrepresentable[object-literal]` (402). Not a sample.
None of them is IR-only on the base.

Method (stub): the construct is rewritten in memory on the assembled source
into a form the IR already admits, the file is recompiled, and it counts as
gained only with zero legacy units.

- `own`: `R.hasOwnProperty(K)` / `R.propertyIsEnumerable(K)` becomes
  `(assert._isSameValue(R, K) === true)`: both operands cross as boxed dynamic
  values, the result is a boolean. That is what `dyn.own_property` does.
- `lit`: a top-level `var o = { k: v, … }` in the test body becomes
  `var o = {}; o.k = v; …`.

```bash
# scratch tree: git archive 0ee4c49855 src tests scripts package.json tsconfig.json | tar x
#               + symlinks node_modules, test262 (read only)
python3 mklist.py                                  # population, 3 shards, seed 7341
ROOT=$TREE LIST=list-$i.txt OUT=out-$i.jsonl \
  JS2WASM_IR_SHAPE_DIAG=1 JS2WASM_IR_MODULE_INIT_ALL_REJECTS=1 \
  node --import tsx hop.mts                        # cwd = $TREE, i = 0..2
python3 agg.py                                     # yield, receiver classes, set cover
ROOT=$TREE LIST=gained-own.txt OUT=uses-gained.jsonl node --import tsx uses.mts
python3 screens.py uses-gained.jsonl               # cost of the trust screens
```

### Yield: label count against files gained

| lever | label count (files) | files with the construct | files that become IR-only |
|---|---|---|---|
| own-property method call (`own`) | 702 | 1,036 | **68** (6.6 %) |
| object literal in a script var (`lit`) | 402 | 420 | 46 |
| both stubs in one file | | 74 | 0 beyond the two above |
| `harness:propertyHelper.js` (#7190) | 673 | | not stubbed; 0 sole in the 968 below |
| `expr-ident-not-in-scope(Function)` | 997 | | not stubbed; 899 of the 997 include propertyHelper |

The label overstates this lever tenfold. The two stubs are disjoint: 114 files
in total. No stub compile failed and none hit a post-claim error.

A first run with a stub that answered a dynamic value instead of a boolean
gained 0 and produced post-claim errors (`arg 0 of call to assert is dynamic,
expected i32`). The result type is part of the measurement.

### The 68, by receiver

Every one of the 68 calls `hasOwnProperty` with a string-literal key, at the
top level of the script.

| receiver | files gained | files with that receiver |
|---|---|---|
| script `var o = {}` | 38 | 414 |
| script var holding `Object.create(…)` | 12 | 184 |
| script var holding `Object.getOwnPropertyDescriptor(…)` | 8 | 86 |
| built-in global (`Number` 6, `String`, `Error`, `Object`) | 9 | 35 |
| member expression (`a.b`) | 1 | 97 |
| script array | 0 | 76 |
| `propertyIsEnumerable` (any receiver) | 0 | 36 |
| call inside a function | 0 | 4 |

How the 67 receiver bindings are otherwise used (why #7335's allow-list
refuses them): operand of `Object.defineProperty` 37, of
`Object.getOwnPropertyDescriptor` 25, member read 45, member store 8.

### What still blocks the other 968 files after the stub

By file count; `sole` = the only reason left. The last column is a greedy set
cover: files freed when that reason is removed after the ones above it. It is
read from labels, so it is an upper bound for each step.

| files | sole | reason | owner | freed at that step |
|---|---|---|---|---|
| 535 | 80 | `expr-object-static-descriptor` (accessor or non-literal descriptor) | #7338 S3/S4 | 80 |
| 246 | 0 | `vardecl-let-closure` (`var f = function () {…}`) | separate | 57 |
| 136 | 22 | `delete o.p` as a statement | separate | 60 |
| 92 | 39 | `forin-receiver-not-dynamic-externref` | separate | 55 |
| 82 | 0 | `expr-new-module-binding-callee` (`new Con()`) | separate | 42 |
| 86 | 21 | `expr-object-static-operand` (array, function or struct operand) | #7338 S3 | 27 |
| 46 | 1 | `vardecl-module-storage-unrepresentable[object-literal]` | separate (below) | 25 |
| 50 | 0 | `vardecl-module-storage-unrepresentable[empty-array]` | separate | 23 |
| 31 | 23 | `delete o.p` in value position | with the delete lever | 23 |
| 104 | 1 | `expr-ident-not-in-scope(Function)` | #7190 | |
| 97 | 0 | `harness:propertyHelper.js` | #7190 | |

Reasons per still-blocked file: one 289, two 266, three 248, four 105, five or
more 60.

### Related levers: same issue or not

- **Object literal in a script var: separate.** The stub gains 46, all with
  constant values, 44 of them in `built-ins/Object/getOwnPropertyDescriptor`.
  But the stub overstates it: legacy decides the storage of a script var, and
  it widens `var o = {}; o.p = 1` into a closed struct, which the IR then
  refuses (`objectlit-empty`, 301 files after the stub). The real lever is
  agreeing with legacy on that storage, a different mechanism from this one.
  File it on its own and measure with a stub that models the struct.
- **propertyHelper harness: separate, #7190** (in progress, another owner). It
  is never the sole blocker here.
- **`Function` global: not a lever of its own.** 899 of its 997 files get the
  label from the propertyHelper include, so it resolves with #7190. The other
  98 use `Function.prototype.<m>` in the test body (27 sole).

## Implementation Plan

### Mechanism

`hasOwnProperty` and `propertyIsEnumerable` become two rows of #7338's table in
`src/ir/object-statics.ts`. A row of this kind is spelled
`<receiver>.<name>(key)` instead of `Object.<name>(…)`; the receiver is its
first operand. Everything else is the table's: operands cross as carriers,
the first operand is tested at run time, one native call, refusal at
selection.

| row | spelling | operands | first operand | answer |
|---|---|---|---|---|
| `hasOwnProperty` | `R.hasOwnProperty(k)` | receiver, key | coercible (not `undefined` / `null`) | boolean, `dyn.own_property` |
| `propertyIsEnumerable` | `R.propertyIsEnumerable(k)` | receiver, key | coercible | boolean, `dyn.own_property` |

The two rows differ only by name. No row gets a branch the other lacks.

The per-binding allow-list is replaced by one fact about the source,
`ownPropertyTestsArePristine(file)`: no object in the program can carry a
member named like the row other than the realm's own. It holds when all of:

1. The method name appears only as the name of a plain member read (today's
   `methodIsOnlyRead`: no string literal, no object-literal key, no store,
   delete or define of it).
2. No member is installed under a name the source does not spell: no store
   through `x[e]` and no `Object.defineProperty(x, e, …)` where `e` is not a
   constant (a string or number literal, a signed number, `true`, `false`,
   `null`, the global `undefined` / `NaN` / `Infinity`).
3. `Object.prototype` is not patched (`sourceMayPatchPrototype(file, "Object")`),
   there is no reflective route (`sourceNamesReflectiveRoute`), and no dynamic
   code may run (the realm's `dynamicCodeMayRun`).
4. No object without `%Object.prototype%` on its chain and no exotic receiver
   can exist: the source does not name `Proxy`, `JSON` or `fromEntries`, and
   every `Object.create` has an object literal, `X.prototype`, a `new`
   expression or a function as its first operand.

Item 2 is what the allow-list existed for (`g(o, "has" + "Own…")` needs a
computed store somewhere in the source). Item 4 is a deny-list, which is
acceptable here because the set of built-ins that create keys from data is
fixed and standalone has no host objects.

Measured cost of the fact: all 68 gained files pass it, and all 41 files that
are IR-only today with an own-property call pass it (so none is lost when the
allow-list goes). With "literal" instead of "constant" in item 2, 11 of the 68
fail (`Object.defineProperty(obj, undefined, {})` and siblings).

### Module placement

- **Selection**: `src/ir/object-statics.ts` owns the two rows and matches
  both spellings in `objectStaticCallPlan`. The fact lives in
  `src/ir/object-integrity.ts` beside `objectStaticsArePristine`, computed in
  the same `sourceIntegrityFacts` walk (one scan of the source, not two).
  `select.ts` keeps its one hook for the table.
- **Lowering**: `emitObjectStaticCall` in `src/ir/open-object-carrier.ts`
  answers a test row with `builder.emitDynOwnProperty` after the row's
  first-operand guard. `from-ast.ts` keeps its one hook
  (`tryLowerObjectStaticCall`).
- **Integration**: nothing new. `dyn.own_property` and its two providers are
  already registered (`integration.ts`, `emitOwnPropertyTest`).

### What it reuses

- The table, `objectStaticCallPlan`, `ObjectStaticCall`, and the refusal
  codes `expr-object-static-<shape|arity|untrusted>` and
  `expr-object-static-operand`.
- `lowerCarrierOperand` for both operands, `emitThrowTypeErrorIfNullish` for
  the receiver, `dyn.own_property` for the call. No new IR node, no new
  runtime code, no host import.
- `sourceIntegrityFacts`, `sourceMayPatchPrototype`,
  `sourceNamesReflectiveRoute`, `sourceWritesMemberNamed`.
- The capability `native-own-property-test`, which #7335's arm already asks.

### Duplicates it removes

1. **#7335's own-property arm.** `ownPropertyMethod`, `isReference`,
   `everyUseIsServed`, `isServedUse`, `ownPropertyCallMethod` and
   `methodIsOnlyRead` in `dynamic-home-open-object.ts` have no other user
   after #7338 and are deleted (about 150 of its 197 lines).
   `writerKnowsItsStrictness` is the one export that stays.
2. **The selector's side channel.** `admittedOwnPropertyCalls`,
   `admitDynamicHomeOwnPropertyCall`, `dynamicHomeOwnPropertyMethod`,
   `admittedOwnPropertyCallMethod` and `DYNAMIC_HOME_QUERY` in `select.ts`,
   and `lowerOwnPropertyMethodCall` in `from-ast.ts`. The selector records a
   decision in a `WeakMap` for from-ast to read; both now read the plan, the
   #7276 / #7338 pattern.
3. **The uncurried alias's own copy of the row.** `UNCURRIED` and
   `UncurriedObjectAliasMethod` in `uncurried-object-alias.ts`
   (`__hasOwnProperty(o, k)`) read the row's name, arity and capability from
   the table, as `STORED_STATICS` already does for its two `Object` rows. The
   literal union `"hasOwnProperty" | "propertyIsEnumerable"` repeated in
   `builder.ts`, `integration.ts`, `nodes.ts` and `lower-generic.ts` becomes
   one exported type.

### Slices

Both slices are gated on the 1,392-file set plus the 41 IR-only files, with
the same gates as #7338: the stated gain, **0 lost**, **0 post-claim errors**,
**0 gc binary changes**, and unchanged pass/fail on every file whose unit
routing changed.

**S1: the two rows, the fact, receiver = a value already on the dynamic
carrier. Expected gain: 58 files.**

- Receiver: an identifier resolving to a dynamic module binding or a dynamic
  parameter, or a table call's result. That is the operand predicate
  `isPhase1ObjectStatic` already applies, without the "boxable concrete" arm:
  a receiver the IR types as an array, a string, a number or a struct is
  refused as `expr-object-static-operand`.
- Key: any Phase-1 value, crossed as a carrier.
- Exactly one argument, no spread, no optional chain.
- Delete duplicates 1, 2 and 3 in this slice, not after it.
- Covers script `var o = {}` (38), `Object.create` results (12) and
  `Object.getOwnPropertyDescriptor` results (8).

**S2: built-in constructors as receivers. Expected gain: +9 (67).**

- `Number.hasOwnProperty("MAX_VALUE")` and siblings: the receiver is an
  ambient constructor read as a value.
- Before admitting, verify per constructor that `__hasOwnProperty` answers
  for that built-in's own properties as legacy's by-name lowering does
  (`call-receiver-method.ts`, the `hasOwnProperty` arm). A constructor whose
  answer differs stays refused.
- If the receiver cannot cross as a carrier without new code, drop S2 and
  record why. It is 9 files.

Not planned, because the stub gains nothing there: array receivers (76 files),
`propertyIsEnumerable`-only work beyond the shared row (36 files), calls
inside functions (4 files), `new X()` receivers. The one member-expression
file is not worth an arm.

### Evaluation order

- `R.hasOwnProperty(k)` reads the method from `R` before it evaluates `k`, so
  a nullish receiver throws before the key runs. Order: lower the receiver,
  emit the nullish guard, lower the key, call. The statics evaluate every
  operand before their guard. The row states which (`guard: "after-first"`
  against `"after-operands"`), and `emitObjectStaticCall` takes operand
  thunks, as it already takes definition thunks.
- The native applies ToPropertyKey to the key, then tests the receiver, the
  spec's order (§20.1.3.2 steps 1 and 2).
- The guard is not optional: the natives answer `false` for a nullish
  receiver (`src/codegen/object-proto-has-own-property.ts`), and a script var
  on the dynamic slot can be `undefined`.

### Refusal at selection only

The plan is total. Reasons: `expr-object-static-shape` (spread, optional
chain), `-arity` (not one argument), `-untrusted` (the fact fails or dynamic
code may run), `expr-object-static-operand` (the receiver or key is no
carrier). from-ast treats a refused plan as an invariant violation, as it
does for the statics. `expr-module-scalar-method(.hasOwnProperty)` and
`expr-array-method-not-lowerable(.hasOwnProperty)` no longer occur; other
methods keep both labels.

### JS environment

The rows are admitted only with `native-own-property-test`, which a JS
environment does not have. There the plan answers `undefined` for the method
spelling and the existing arms run unchanged. No host import is added.

### Tests to add

`tests/issue-7339.test.ts`, standalone, each case asserting both the result
and that the compile has no legacy unit:

- `var o = {}; Object.defineProperty(o, "p", { value: 1 });` then
  `Object.getOwnPropertyDescriptor(o, "p")` and `o.hasOwnProperty("p")`
  (the allow-list refused this);
- `var d = Object.getOwnPropertyDescriptor(o, "p"); d.hasOwnProperty("value")`;
- `var n = Object.create({}, { p: { value: 1 } }); n.hasOwnProperty("p")`;
- `propertyIsEnumerable` true and false on the same shapes;
- an inherited key answers `false`;
- `var u; u.hasOwnProperty(f())` throws a TypeError and `f` does not run;
- refusals, each asserting the unit stays legacy with the stated code and
  still passes: a source that stores `o.hasOwnProperty = f`; one with
  `x[k] = v` for a non-constant `k`; one with `"hasOwnProperty"` as a string;
  an array receiver; two arguments;
- a selector test that fails if an own-property call is admitted while the
  fact is false.

### Acceptance criteria

Correctness:

- S1 gains at least 50 of the 58 predicted files on the 1,392-file set
  (#7338's stub predicted 59 and the real change gained 38 with 33 in common,
  so a shortfall is explained file by file, not waved through); S2 its 9 or
  a recorded reason.
- 0 files lost among the 41 IR-only files with an own-property call and on a
  seeded 300-file sample of the whole ES5 set.
- 0 post-claim errors on the set.
- Every file whose unit routing changed passes or fails exactly as it does
  legacy-only (`scripts/run-test262-paths.mts --standalone`).
- JS-environment binaries byte-identical on the playground examples and every
  third file of the set.
- ES5 is a completed edition: no ES5 row may regress in the merge group.

Code quality:

- `select.ts` and `from-ast.ts` each hold one hook for the table and end with
  a net line change ≤ 0.
- `dynamic-home-open-object.ts` loses its own-property arm entirely; no
  export of it is left unreferenced (`check:dead-exports`).
- One definition of the two method names in `src/ir/`.
- The fact is computed in the existing `sourceIntegrityFacts` walk; no second
  walk of the source for the same question.
- No loc or func budget grant.

## Risks and unverified assumptions

- **The stub is an estimate.** It crosses operands through a function-object
  member call and compares the answer with `true`. It does not run the trust
  fact; that was checked separately on the test bodies (68 of 68 pass), not on
  the assembled source. The default harness has no computed store, but the
  fact must be confirmed on assembled sources in S1.
- **propertyHelper will fail item 2** (`obj[name] = newValue` in
  `isWritable`). No gained file includes it, and its includers are blocked by
  #7190 anyway. When #7190 lands, item 2 needs a per-function refinement or
  those files stay refused here.
- **`__hasOwnProperty` on non-`$Object` receivers** (a descriptor object
  returned by the runtime, a built-in constructor) is assumed to answer as
  legacy's by-name call does. Legacy calls the same native for the same
  receivers, so a difference would already be a legacy bug, but it was not
  run.
- **Base.** Everything is measured on the #7338 head. On main without #7338
  the gain is smaller, since most gained files also call a table static.

## Not covered

- Object literals, arrays and closures in script vars, `delete`, `for-in`
  receivers, `new` on a script var: their own levers, ranked above.
- The propertyHelper harness and the `Function` label: #7190.
- `Object.prototype.hasOwnProperty.call(o, k)` in a test body.
- A general dynamic method call that looks the method up at run time. It
  would need no proof, but the native member read does not reach an open
  `$Object`'s implicit `%Object.prototype%` (the key screen in
  `isServedUse`; #7304 is the same gap for `in`).

## S1 result (2026-11-14)

Built on main with #7338's review shape (`select-object-statics.ts`: the three
leaf sets, `admitsCarrierUse`, the escape rule, the admitted-call gate).
Measured with the branch merged with main `281b60192d` (after #7221 and
#7226) and that tree as the base, standalone, original harness,
`JS2WASM_IR_SHAPE_DIAG=1 JS2WASM_IR_MODULE_INIT_ALL_REJECTS=1`, one process
at a time.

Population: the 777 ES5 files of `es5-map-1111` that carry an own-property
label (`expr-module-scalar-method(.hasOwnProperty)` 702,
`expr-array-method-not-lowerable(.hasOwnProperty)` 77, overlapping), plus the
41 IR-only files whose test body calls an own-property test: 818 files.

| | files |
| --- | --- |
| gained (IR-only now) | 53 (35 `defineProperty`, 10 `create`, 5 `getOwnPropertyDescriptor`, 3 `defineProperties`) |
| lost | 0 |
| units newly legacy | 0 (legacy units 1,261 → 1,208) |
| new compile errors | 0 |
| post-claim errors | 0 (0 on main) |
| routing changed | 53 (the gained files) |

- **#7338's 2,757-file set:** 40 gained, 0 files lost, 0 units newly legacy,
  0 new compile errors, 0 post-claim errors.
- **Verdicts:** the 53 routing-changed files all pass under
  `scripts/run-test262-paths.mts --standalone` on this branch and on main, and
  all 53 pass in the CI standalone baseline.
- **JS-environment (gc) bytes:** identical on 445 files. They are the 53
  routing-changed files, every fourth population file, and 200 blocked ES5
  files that do not mention either method.
- **Probe matrix:** 39 bare programs, run against node (`hop7339/matrix.json`
  in the review scratch). The receivers are a dynamic home, a descriptor
  result, an `Object.create` result, an object literal, an array, a function,
  a primitive wrapper, a string primitive, a built-in constructor,
  `null` / `undefined`, and a dynamic parameter. The keys are literal,
  computed, number, inherited, non-enumerable and accessor.
  - The rest are an own or patched `hasOwnProperty` (on the object, in a
    literal, defined, under a computed key, on `Object.prototype`),
    `Object.create(null)`, `Object.prototype.hasOwnProperty.call` and two
    arguments.
  - 15 claimed on this branch against 9 on main; none of main's is lost, and
    every claimed one answers as node does.
  - 10 programs answer differently from node in legacy itself, which is a
    legacy bug; they stay refused (IR equals legacy).

S1 gains 53, against the 58 this plan predicted for S1 on a different base
(the #7338 head) and a different population (1,392 files). The shortfall was
not explained file by file.

### Differences from the plan

1. **Lane.** The test rows need the table's lane (`native-object-statics`)
   as well as `native-own-property-test`. A JS environment's native regime
   has `native-own-property-test`, so with that capability alone the rows ran
   there and changed gc output on 13 files. On WASI no script `var o = {}` is
   an open `$Object` (measured), so #7335's arm never ran there either.
2. **`JSON`.** The trust fact's item 4 allows `typeof JSON` and
   `JSON.stringify`: every test's assert.js formats values with
   `JSON.stringify`, and the plan's rule refused all 42 files that are
   IR-only on main. `JSON.parse` and any other `JSON` use still distrust.
3. **Two gap rules where a test makes a unit reachable** (narrowed and
   gated by the program in review round 1, below). #7335's allow-list
   also kept out two shapes main gets wrong. Both are refused at select in a
   unit holding an admitted own-property test; a unit the statics alone reach
   keeps #7338's routing.
   - A read of an `Object.prototype` key on a carrier answers a different
     value: the dynamic read does not return the realm's inherited member
     (#7304). Refused as `expr-carrier-inherited-member`.
   - A loose `null` compare on a dynamic module binding is claimed and then
     demoted (#7214). Refused by the compare verdict.

   Without them, programs main refused were claimed and answered wrong or
   demoted after the claim (`var o = {}; if (o.hasOwnProperty !==
   Object.prototype.hasOwnProperty) …`).
4. **The unit index lists calls by row name**, `Object.<static>` and
   `R.<test>`. The file gate (does the table make carriers?) counts only rows
   that answer or extend an object.
5. **Evaluation order is the row's `test` flag** (replaced in review round 1
   by a `test` plan kind with its own emitter), not a `guard:` field:
   `emitObjectStaticCall` takes operand and definition thunks; a test row
   lowers the receiver, tests it, then lowers the key.
6. **The names have one definition:** `IrInstrDynOwnProperty.test`, named
   `OwnPropertyTest` in `ir/nodes.ts`. The IR dialect gate allows neither a
   dialect import outside `core/nodes.ts` nor a non-instruction declaration
   in the dialect.
7. **After #7221 (#7340)** the uses scan is `dynamic-home-uses.ts`, shared
   with the primitive wrapper. `dynamic-home-open-object.ts` lost its last
   export and is deleted. `ServedUsePolicy.servesMemberCall`, which only the
   wrapper still implemented (as `() => false`), is dropped.
8. **Size:** `select.ts` −42 net, `from-ast.ts` −14. `builder.ts` and
   `integration.ts` are +1 each for the `OwnPropertyTest` import, granted
   above. The plan asked for no grant at all.
9. **S2** (built-in constructors as receivers) is not built.
   `Number.hasOwnProperty(…)` stays refused (`expr-ident-not-in-scope`).

### Not verified

- The shortfall against the plan's 58 has no file-by-file account.
- The trust fact is checked on assembled, elided sources only through the
  census. 63 population files are refused as `untrusted`; their reasons were
  not broken down.
- WASI and the JS environment: by lane, nothing changes there. Measured only
  as gc bytes on 445 files, and with a three-program WASI probe.

## Review round 1: NOT MET → fixes (2026-11-14)

PR #7234 at `8db70d18aa` was reviewed NOT MET. Each finding and what was done:

| Finding | Disposition |
| --- | --- |
| **B1** — the i32 answer broke `+`, `==` and local typing where the call is typed `any` | Fixed by the design decision below. The reviewer's five `plus-*` cases answer as node does, as on main. |
| **B2** — `expr-carrier-inherited-member` refused units main gets right (`typeof o.toString`) | Narrowed to the read that is actually wrong (below). The reviewer's `toString` cases are claimed again, as on main. |
| **S1** — `row.test` was a hidden mode switch, and statics took operand thunks | Two plan kinds: `call` (the statics, plain operands, `emitObjectStaticCall`) and `test` (`emitOwnPropertyTest`). They share the lane and trust helpers and the nullish guard. |
| **S2** — the two gap rules were gated by the unit | Both are gated by a program fact instead: the file holds an admitted own-property test. Measured on the reviewer's `e.json` `ln*` cases: routing equals main. |
| **S3** — `hasObjectPrototypeChain` was unsound and duplicated the create row's check; a second key/write scanner | `hasObjectPrototypeChain` is deleted. Every `Object.create` in the program must make from a prototype the create row admits (`isAdmittedPrototype`), and a mention that is not a direct call distrusts. The unspelled-member fact is now `sourceMayWriteUnspelledMember` in `shared/intrinsic-prototype-writes.ts`, inside the existing walk. |
| **S4** — an untrusted test refused a unit main claimed (`t` on a parameter) | A test the table does not answer is no table call (below). |
| Nits | One `./nodes.js` import in `open-object-carrier.ts`; no `OwnPropertyTest` casts. |

### Design decision: the answer follows the call's static type

Superseded in review round 2 (below): the representation is main's for the
receiver, not the checker's type of the call.

A test's result representation follows the checker's static type of the call,
which is what every consumer's proof reads. It is decided once, in
`objectStaticCallPlan`, as the test plan's `answer`:

- a call typed `boolean` (`var o = {}`, a descriptor result) answers the i32
  boolean, as before;
- any other call (a dynamic parameter, `var o; o = …`, an `Object.create`
  result) computes the same i32 and boxes it onto the carrier
  (`irDynamic(JS_TAG_IDS.Boolean)`), as main's dynamic method call answers.

The selector's carrier leaves (`staticCall`), from-ast's
`expressionProducesDynamic`, `trackedModuleInfluenceIsBoolean` and the
emitter all read that field; none of them asks the checker again. The boxed
boolean is a carrier, but it is not a table result: `escapesUnit` guards the
statics' objects, and a boolean crosses a call as any of main's dynamic values
does. Without that split, 10 `Object.create` files were lost to
`expr-carrier-escapes-unit` (census 43 instead of 53).

A test the plan cannot answer is not a table call: untrusted, another arity, a
spread or an optional call. The receiver's own arms then decide exactly as on
main, so no refusal is introduced.

### The inherited-member gap, measured

Measured with each `%Object.prototype%` key read as a value on an open
`$Object` (`var o = {}`, a `defineProperty` result, an `Object.create`
result). The member read answers the realm's member only for `toString`. For
`hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `toLocaleString`,
`valueOf` and `__defineGetter__`, the read and `typeof` answer wrong on main
as well. Examples: `function t() { var o = Object.defineProperty({}, 'a', …);
return typeof o.valueOf; }`, and `o.hasOwnProperty !==
Object.prototype.hasOwnProperty`.

Dropping the rule outright made head claim and answer wrong in programs main
refuses. One example is `var o = {}; if (o.hasOwnProperty !==
Object.prototype.hasOwnProperty) throw …; o.hasOwnProperty("zz")`. So the rule
stays, with two changes:

- it is limited to the keys that read wrong (every own key of
  `%Object.prototype%` but `toString`);
- it is gated by the program fact.

The program-fact condition is a deliberate **scope limit**, not a soundness
argument. The #7304 gap exists with or without a test in the file. This PR
refuses the read only where its own tests newly make units reachable, and
leaves the statics' units on main's routing, wrong answers included. The
loose-`null` rule is limited the same way.

**Residual.** In a file with an admitted test, a unit that reads such a key as
a value from a carrier is refused. Main claims some of these units and answers
them wrong, for example the reviewer's `valueOf` and `hasOwnProperty`
variants. Head keeps them legacy. In the probes, 3 of them now answer
correctly, and in the other 3 legacy is wrong too. In a file with no admitted
test, main's wrong answers are unchanged. The fix is the member read (#7304), not this table.

### Measurements (branch at `b70ba8df6b`, main `8e2a65b374`, whose `src/` equals `281b60192d`)

Every run used one process at a time.

- **Census 818:** 53 gained, 0 lost, 0 units newly legacy (1,261 → 1,208), 0
  compile errors, 0 post-claim errors. These are the same 53 files as before
  the review.
- **#7338's 2,757-file set:** 39 gained (40 before the review), 0 lost, 0
  units newly legacy, 0 new compile errors, 0 post-claim errors. The missing
  file was not identified. The likely cause is the stricter `Object.create`
  trust check (S3).
- **Verdicts:** the 53 routing-changed files all pass under
  `run-test262-paths.mts --standalone`. All 53 also pass in the CI standalone
  baseline.
- **gc bytes:** identical on 445 files, and on the reviewer's 364-program
  `gc.json`.
- **Reviewer case sets `a2`, `b2`, `c2`, `d`, `e`, head vs main:**
  - 0 post-claim errors on head. Main has 4, in `param-recv-str`,
    `loose-null-test-other-unit` and `p-str:h/e`.
  - 0 units lost that main answers correctly.
  - No head IR answer differs from main's.
  - The only units lost are `e/inh2-test`. Main's IR answer there is wrong,
    and so is legacy's.
- **Probe matrix (39 programs):** 16 claimed whole against 9 on main; every
  claimed one answers as node does.

## Review round 2: NOT MET → fixes (2026-11-14)

PR #7234 at `5b63e3addf` was reviewed NOT MET with one blocker, B1′.

- **B1′.** A test on a receiver main lowered as a dynamic method call still
  answered the plain i32 when the checker typed the call `boolean`. Consumers
  from-ast cannot lower for an i32 then met it (`== 1`, `=== 1`, `== 'true'`,
  `+ 1`, `.constructor`).
- **Should-fix.** B2's file-level condition is documented as a scope limit
  (above).
- **Nit.** from-ast no longer builds a primitive classifier per call: the plan
  needs none (below).

### Design decision (refines round 1): main's representation for the receiver

Superseded in review round 3 (below): the row is a fallback arm beside main's,
and in its territory the representation is the checker's type of the call.

The answer is the representation main gave the same call. It is decided once,
as the test plan's `answer`, from the receiver kind:

- **i32 boolean** only on a #7280 dynamic home: a script
  `var o = {}` or (#7341) `var o = new Object()` on the dynamic slot that
  legacy keeps as an open `$Object`. These are the receivers #7335's arm
  answered as the i32 on main.
- **Boxed onto the carrier** on every other receiver, whatever the checker
  says. This covers a local or parameter, a table result held in a local,
  `var o; o = …`, an `Object.create` result, and everything newly admitted.
  That is what main's dynamic method call produced.

The selector decides the receiver kind (`isDynamicHomeReceiver`,
`select-object-statics.ts`) and records it. from-ast's plan reads the record
(`selectedDynamicHomeReceiver`), so both sides plan the same answer, as
#7335's arm recorded its admitted calls on main. The plan asks the checker
nothing.

### Where a boxed boolean meets the checker's types

The IR still types some slots from the checker. A boxed test the checker
types `boolean` would land there as the i32, so it is refused at select:

- **A call's parameters and a function's result** (the lattice):
  `assert(desc.hasOwnProperty('value'))` was claimed and then withdrawn.
  `escapesUnit` now refuses it in any file that holds a table call or a test.
  Cost: 3 `defineProperties` files that round 1 gained with the i32 (census
  53 → 50).
- **An array literal's elements**: refused as `expr-boxed-test-array-element`,
  but only where main did not lower the call. On an open object (#7341's
  `readsCarrier`), main lowered it already as the carrier's method call with
  the same answer, so its routing stays main's. That includes main's
  post-claim error (`k/dploc:arr`); refusing it there would drag
  `<module-init>` out.
- **A boxed test is no open object.** #7341's open-object leaves took it for
  one, and refused `b.constructor` on it as an inherited-member read. A test
  answers a boolean: no object, boxed or not.

Object literal fields, conditional arms and template substitutions holding a
boxed test are withdrawn after the claim on main and on head alike. These are
main's gaps for any dynamic method call result.

### Merge with #7214 (#7341, `new Object()` homes)

- `dynamic-home-open-object.ts` stays deleted. #7341's change to it (a
  `new Object()` home) is folded into the dynamic-home receiver through
  #7341's `isEmptyObjectExpression`.
- `compareVerdict` uses #7341's `readsCarrier` for the carrier compare. The
  #7339 loose-`null` rule covers the other dynamic module bindings.
- `readsInheritedMember` asks `readsCarrier` instead of `lowersToCarrier`.

### Measurements

Branch `ecb26514cc` against main `08b2e8433a` (after #7214). One process at a
time.

| | result |
| --- | --- |
| Census 818 | 50 gained (53 in round 1), 0 lost, 0 units newly legacy, 0 compile errors, 0 post-claim errors |
| #7338's 2,757-file set | 39 gained, 0 lost, 0 units newly legacy, 0 post-claim errors |
| #7341's 23 gained files | all 23 IR-only on head, 0 post-claim errors |
| Verdicts | the 50 routing-changed files all pass, here and in the CI standalone baseline |
| gc bytes | identical on 445 files, the reviewer's `gc.json` (364) and `r2gc.json` (357) |
| Related test files (7106 aliases, 7128, 7276, 7280, 7335, 7338, 7339, 7341) | 443/443 pass |

Reviewer case sets `a2`, `b2`, `c2`, `d`, `e`, the `r2-*` sets (`k`, `k2`,
`l`, `l2`, `m`), and `f`–`j`, `n`–`q`, head vs main:

- **Post-claim errors:** none on head that main lacks. Main has 4 that head
  does not.
- **Units lost:** only units main answers wrong. These are the `l2`
  inherited-member rows with a test in the file (all 14 throw on main) and
  `e/inh2-test`. The `l` rows are the same programs without the output check.
- **a2:** no unit lost against main. Round 1 claimed 21 `a2` units that are
  now boxed and refused: `var o = {}; o.a = 1` (no dynamic home) and a
  descriptor result in a script var, returned from `t`. Main refuses them
  too, so the cost is against round 1, not main.

## Review round 3: NOT MET → fixes (2026-11-15)

A second, fresh reviewer ran 1,262 bare programs against PR #7234 at
`1f09b0537e`. None answered wrong. But head had 13 post-claim errors main
lacks, and lost 74 units that main answers correctly.

| Finding | Disposition |
| --- | --- |
| **B1**: a script var holding a table result, read into an array element or object field, was claimed and then failed (`[o.hasOwnProperty('a')][0]`, `({ f: … }).f`) | Fixed by the design below. The receiver is the row's territory and is typed `boolean`, so the test answers the i32, which both positions build. `R2`/`R3` are claimed and correct. |
| **B2a**: a dynamic parameter under `+` was refused (`expr-wrapper-carrier-position`), losing 5 units | Fixed by RULE 1: a parameter's test is main's dynamic method call again (`cases-dparam` equals main). |
| **B2b**: a struct-typed parameter's test was refused at select, and the call-graph closure dragged 69 units | Fixed by RULE 1: main's route; no unit lost on `cases.json`. |
| **S1**: the receiver kind travelled through a module-global `WeakSet` | Removed (RULE 3). |
| **S2**: consumers re-classified the call, with four different "is this a carrier" answers; `createObjectStaticSelector` was 285 lines | Removed. There is one leaf (`staticCall`, main's plus the plan's `answer`) and one object-result view of it. The array-element and boxed-escape refusals are gone. |
| **S3**: holes in the trust fact (a shadowed `NaN`/`Infinity` key, `Object['defineProperty']`, an alias, `.call`/`.apply`) | Install detection is in the shared write scanner's one walk (`installsUnspelledMember`). `defineProperty` by any name route the walk reads counts, or reached other than as a direct call (alias, `.call`, `.apply`). So do a computed literal key and a store or define whose key is not constant. `NaN`/`Infinity` are shadow-checked like `undefined` (`isUnshadowedGlobalConstant`). Each hole has a `NOT_ROW` test row. |
| **S4**: `OWN_PROPERTY_TESTS` was defined twice, and the trust fact split across two walks | One definition in `object-statics.ts`, which #7335's file uses too. The spelled names and `Object.create` prototypes moved into the shared walk (`sourceSpellsName`, `sourceCreatePrototypes`); `object-integrity.ts` is main's again. |

### Design (replaces round 2's "receiver kind" rule)

- **RULE 1: the row is a fallback arm.**
  - #7335's arm is restored byte-for-byte from main: `dynamic-home-open-object.ts`, its selector glue and its from-ast lowering.
  - The table's test row is asked only at main's `expr-module-scalar-method` refusal (`select.ts`, in `isPhase1Expr`). That refusal is a method call on a script var, reached after every other arm.
  - The plan (`ownPropertyTestPlan`) stands only when:
    - the receiver is a script var on the dynamic slot;
    - #7335's arm does not admit the call (main's own predicate `dynamicHomeOwnPropertyMethod`, and in from-ast main's own record `admittedOwnPropertyCallMethod`).
  - Every other call keeps main's route.
- **RULE 2: in the row's territory, the representation is the checker's type of the call.** Typed `boolean`, the test answers the i32; anything else is boxed onto the carrier. Consumers apply their existing rules. Where an existing rule admits what from-ast cannot build, that is main's gap (listed below), not patched per position.
- **RULE 3: no side channel.** Both sides call the same pure plan with the same inputs:
  - the receiver's module binding: the selector's `valueKind`, and the from-ast resolver's type, both `dynamic`;
  - #7335's admission.
- One primitive classifier per checker for every site (`makeIrPrimitiveExpressionClassifier`, review round 4).

### Main's general gaps the row now reaches (not patched, per RULE 2)

An i32 boolean meets two consumer rules that admit what from-ast cannot build.
Main has the same failure for any i32 boolean (`var b = x > 0`), reproduced on
main by the review scratch `rv7234b/gap.json`:

- `b.constructor` on an i32 (`property access .constructor on i32 is not in slice 2`): 6 `*:localctor:T:mod` rows of `cases.json`.
- `g() == 1` where `g` returns an i32 boolean (`Phase 1 requires matching operand types for '=='`): 3 `*:reteq:T:fn` rows.

These 9 are the only post-claim errors head has that main lacks. The units hold
a test main refused at select, so main claims none of them.

### Measurements

Branch `fbe56ebef6` against main `7996e61a23`, one process at a time.

| | result |
| --- | --- |
| Census 818 | 53 gained, 0 lost, 0 units newly legacy (1,261 → 1,208), 0 compile errors, 0 post-claim errors |
| #7338's 2,757-file set | 39 gained, 0 lost, 0 units newly legacy, 0 post-claim errors |
| #7341's 23 gained files | all IR-only on head, 0 post-claim errors |
| Verdicts | the 53 routing-changed files all pass, here and in the CI standalone baseline |
| gc bytes | identical on 445 files, `gc.json` (364), `r2gc.json` (357), `rv7234b/gc60.json` (86) |
| Related test files | 442/442 pass (7106 aliases, 7128, 7276, 7280, 7335, 7338, 7339, 7341) |

Reviewer matrices against the reviewer's main outputs (same main):

- **`rv7234b/cases.json` (1,200):** 0 units lost. The only head-only post-claim errors are the 9 above. 246 cases gain.
- **`rv7234b`, the other sets:** `cases-dparam`, `edge2`, `sound` and `sound2` equal main. `repro` gains 5 cases, with 0 lost and 0 post-claim errors.
- **`rv7234b/edge`:** lost `E10-home-inherited-valueOf` (`t`, `chk`). Main's IR answers it wrong; head refuses the inherited-member read and answers correctly.
- **`rv7234/cases`:**
  - `a2`, `b2`, `c2`, `d`, `e` and `f`–`j`: 0 units lost, 0 head-only post-claim errors.
  - `r2` (`k`, `k2`, `l`, `l2`, `m`): 0 units lost, 0 head-only post-claim errors.
  - Main's wrong answers on local receivers (`l2`, `i`, `g`, `j`) are unchanged: those calls are main's route.

## Review round 4: MET (2026-11-15)

The reviewer confirmed:

- **RULE 1:** 486 main-admitted rows route identically, and standalone bytes are identical on 49/49.
- **New territory:** correct, including on a 238-program set of `any`-typed calls.
- **S3 and S4:** closed.
- **The 9 head-only post-claim errors:** they reproduce on main with plain booleans.

Changes before release; behaviour is unchanged:

- **Same inputs, made loud.**
  - The plan's realm in from-ast reads the territory from the selector's resolver identity: its `valueKind` is `dynamic` exactly when `resolveModuleBindingGlobal` types the global `dynamic`.
  - It reads #7335's admission from main's own record, which #7335's arm writes for every call it admits, before the row is asked.
  - The territory is one predicate, `isOwnPropertyTestTerritory`, used by the plan. `tryLowerObjectStaticCall` throws `selection-preparation-mismatch` when a test in that territory is planned by neither arm.
  - Every claimed test row (the 7339/7335 suites, the census, the reviewer matrices) runs through that check.
- **One classifier.** `makeIrPrimitiveExpressionClassifier` returns one classifier per checker. The selector's options and from-ast's three sites share it; from-ast's own cache is gone.
- **Nits.**
  - The row's call is inlined into `isPhase1Expr` without growing it.
  - The original `toString` programs of the #7335 refusal rows are now CLAIMED rows there.
  - The accepted set is 6 `localctor` + 3 `reteq` (corrected above).

### Accepted residuals

- **The 9 i32-boolean consumer gaps of main.** These are `.constructor` on an i32 and `g() == 1` on a boolean-returning function. In the row's territory, head reaches them where main refused the test at select.
- **The inherited-member scope limit.** `expr-carrier-inherited-member` refuses a value read of a `%Object.prototype%` key other than `toString` on an open object, but only in a file that holds an admitted test. The #7304 gap exists with or without a test in the file.

## Follow-ups

- Fold #7335's arm into the row once the row can serve the dynamic-home receivers the way legacy does (i32 answer, open `$Object`) without losing units.
  - Gate: the #7335 suite, plus `cases.json` main-admitted routing identity.
  - Then delete `dynamic-home-open-object.ts` and its WeakMap.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `400018ff69` (2026-11-15).
