---
id: 7838
title: "Prepared whole-program path: classes as values (class unit body producers, class home and carrier value)"
status: ready
created: 2026-12-06
updated: 2026-12-25
priority: high
feasibility: hard
reasoning_effort: max
horizon: m
sprint: current
goal: ir-full-coverage
parent: 7684
assignee: ttraenkler/L7711
related: [7829, 7833, 7243, 7055, 3522]
---

# Prepared whole-program path: classes as values

## Problem (measured)

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, front door
`wholeProgram: { kind: "prepared-program-required" }`), a class is not a value. Three probes on main `cbeeaf7c`,
all standalone:

- `class C { m() { return 1; } } var x = C;` → "whole-program source producer has no body producer for
  class-instance-method".
- `class C {} C.name` → `identifier "C" is not in scope in <module-init>`.
- `class C {} export { C };` → "export C has no local binding the Prepared path plans".

**Root cause.** `prepareSourceFunctionSignatures` (`src/ir/program-source.ts:1376-1380`) accepts only a
`FunctionDeclaration` unit with a body. Every other terminal unit kind refuses with
`whole-program source producer has no body producer for ${unit.kind}`. A class's constructor, methods and accessors
therefore never get a body, and the class never gets a binding or a value.

### Census

Source: the nightly full-corpus IR standalone measurement, run 47597937260, head `aabc9132`, test262 `b363f29d`,
2026-12-06 02:39 UTC. It has 48,735 rows: 11,962 pass and 31,261 compile_error. Each row is bucketed by the first
refusal in its `error`. Current main `cbeeaf7c` is two merges later (#7892, #7894), and neither touches class units.

| First refusal | Tests |
|---|---|
| no body producer for `class-instance-method` | 1,707 |
| no body producer for `class-static-method` | 1,408 |
| no body producer for `class-instance-getter` | 679 |
| no body producer for `class-static-getter` | 560 |
| no body producer for `class-instance-setter` | 84 |
| no body producer for `class-implicit-constructor` | 49 |
| no body producer for `class-constructor` | 36 |
| no body producer for `class-static-setter` | 15 |
| **subtotal: method-kind body producers** | **4,538** |
| class name not in scope (an identifier the test declares as `class X`) | 5 |
| "class C is exported, and the Prepared path has no class value to export" | 7 |
| anonymous class: "no stable IR class identity" | 4 |
| **total of the three families** | **4,554** |

- All 4,538 rows have `class` in the test body itself; none comes from a harness include.
- By directory: `language/statements/class` 3,009, `language/expressions/class` 1,228, then a long tail
  (compound and logical assignment, `Set.prototype`, `for-await-of`, …).

**Related walls, named and not owned here:**

- `extends` clause evaluated at definition: 601, of which 12 are behind top-level `await`.
- computed key at definition: 113.
- static block or static field initializer: 105.
- decorator: 11.

**Not a class gap:** `ir/from-ast: unknown class X` (1,270, plus 62 inside closures) names built-in constructors
(ArrayBuffer 338, Proxy 325, Promise 146, Map 84, …). That belongs to the "built-in globals as values" foundation.

### Overlap (checked 2026-12-06)

- **#7243** (in-progress, c-lead): dynamic-carrier ops (`box`, `__ir_dyn_call_box`, `dyn.construct`) inside
  class-member components on the ordinary pipeline. It does not cover class values on the whole-program path.
  Its pre-dispatch gate says STOP, but only for an idiom overlap with #7354.
- **#7055** (ready, unclaimed): nested-class support pairs on the JS-host prepared-class route. No overlap.
- **#3522** (in-progress, `ttraenkler/codex`, last touched 2026-11-22): extends the ordinary pipeline's
  `PreparedIrProgram` to class and closure units. It never mentions the whole-program producer (`program-source.ts`,
  `prepared-program-required`).
  - **Note to #3522's owner:** this issue adds class unit body producers to the whole-program source producer. Where
    #3522's class-unit lowering can be shared, this issue reuses it instead of copying it. Please reply on the
    coordination PR if your branch changes those seams.

## Yield and next walls (local unlock, sample)

Measured 2026-12-06 on main `cbeeaf7c` (plus this plan file, branch head `1001fa3c`), standalone, Prepared path
(`TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=<sample>`). The sample is 243 rows
drawn from the 4,538, stratified by refusal kind roughly in proportion (instance methods: 90 rows, 37 % of the
sample, 37.6 % of the census). The unlock is a scratch patch that was never committed (see "What the unlock did").

| Run | pass | fail | compile_error |
|---|---|---|---|
| base (`cbeeaf7c`) | 0 | 0 | 243 (all "no body producer for class-…") |
| unlock | **10** | 4 | 229 |

- pass → not-pass: none. No crash, invariant or internal throw in any row.
- The 4 fails: 3 static accessors (`js.object.define-accessor` on a function object's own bag throws a foreign
  exception: the realm's `define-*` takes an ordinary object, not a function object), and 1
  (`constructor-strict-by-default`) whose write to an undeclared identifier is an abort site, not a ReferenceError.
- Acorn M1 (`pnpm dogfood:acorn-prepared --self-parse --json`, same head): no change. Base and unlock both
  compile (3,674,526 bytes), 0 abort bodies, 5,579 abort sites in the same families, run completed. Acorn has no
  class.

### Next walls (unlock run, first refusal per row)

| Next wall (family, largest normalised messages) | Sample rows | Over 4,538 (×18.7, **estimate**) |
|---|---|---|
| generator or async method: body ("generator C_m needs host-only env.__gen_create_buffer", 91) or value (the unlock refuses a generator method's value, 28; async 4; `await` / `.then` 3) | 126 | ~2,350 |
| private names: `#x` members (16), `this.#x = …` "property assignment on dynamic is not in slice 4" (9), other `__priv` bodies (6) | 31 | ~580 |
| parameter patterns, defaults, rest: "binding pattern is not flat" (21), "destructuring source is not a recognisable vec (dynamic)" (7 incl. object), "rest/default/optional param not in Phase 1" (4) | 28 | ~520 |
| other body or expression walls: object-literal method "closure must have a return type annotation" (5), "ordinary descriptor key/prototype requires an explicit evaluated plan" (5), anonymous-class member without a terminal unit (3), `arguments` beyond `.length` (3), compound member write and a capability-deferred operator (5), 2 singletons | 23 | ~430 |
| class fields (`PropertyDeclaration`, static private field) | 15 | ~280 |
| literal computed keys (`['constructor']`, `[1]`): the unlock does not evaluate them | 6 | ~110 |
| runtime fail (static accessor on a function object 3, abort instead of ReferenceError 1) | 4 | ~75 |
| **pass** | **10** | **~190** |

**Reading.** The body producer is a gate more than a yield: behind it, nearly every class row meets a second wall that
is not a class wall. The largest is generators, half the sample: test262's class directories are generated from
templates whose method is `*method()` or `async *method()`. That is the generator foundation, not this issue. Private
names and parameter patterns come next. This issue's own yield is small (~190 by estimate); its value is that it
removes the gate in front of ~4,500 rows, so the generator, private-name and binding-pattern foundations can be
measured and taken on class rows at all.

### What the unlock did (scratch, never committed)

About 110 changed lines in 6 files plus a 200-line scratch module:

- `program-source.ts` `prepareSourceFunctionSignatures`: a class member unit gets the all-dynamic contract (each
  parameter dynamic; the result dynamic, or none for a setter, a constructor, or a body without `return <value>`).
  A home per top-level class declaration (`moduleInitDynamicHome`), registered in `globalByDeclaration`.
- `program-source-units.ts`: a member unit is lowered from its own declaration by `lowerFunctionAstToIr`; an
  implicit-constructor unit from an empty synthetic body. The Prepared module-init population also holds the named
  class declarations (`collectModuleInitPopulation` excludes them, and the ordinary pipeline shares it).
- `from-ast.ts`: a `ConstructorDeclaration` without a class shape is an ordinary body (not the `_init` ABI); a class
  member binds `this` at entry as a function declaration does (`bindEntryThis`); a `ClassDeclaration` statement and
  a `ClassExpression` on the Prepared lane lower to the class value; the statement stores it into its home (or a
  local cell inside a function).
- scratch `class-values.ts`: ClassDefinitionEvaluation the ES5 way. The constructor is a function object over a
  trampoline to the constructor unit (`js.object.init-function`, constructor flag set); `C.prototype` is read back;
  each method is a function object over a trampoline to its unit, defined with `js.object.define-data`
  (non-enumerable) on the prototype, each accessor with `js.object.define-accessor`, and a static method by an
  ordinary `[[Set]]` on the constructor (enumerable, so wrong: see the realm gap in Risks). An implicit constructor
  without a unit gets a trampoline that returns `undefined`.
- `source-dynamic-contracts.ts`: a program with a class creates function objects (`programObjects`'s
  `readsDeclarationValue`), and a class member binds receivers (`closuresBindReceivers`).
- `module-init-plan.ts`: a startup binding per top-level class declaration (an out-of-band ordinal).
- `ir-program-presentation.ts`: a class member unit and a class join as `slots: "none"` declarations; a class
  declaration is the global witness for its home.

Nothing of the ordinary pipeline's class lowering (`IrClassShape`, `_new` / `_init`, `class.call`) was needed.

## Implementation Plan

**Decision: on the Prepared path a class is a function object with an ordinary prototype object, built at its
definition by the module-init (or the enclosing function), not a struct.** The ordinary pipeline's class lowering is
a closed WasmGC struct projected from the legacy codegen (`buildIrClassShapes(ctx, …)` in `codegen/index.ts`), with a
typed `__self` and the `_new` / `_init` ABI. The whole-program producer has no codegen context, and test262's class
rows observe semantics a closed struct does not have: `C.prototype.m`, property descriptors, `name` and `length`,
`Object.getPrototypeOf`, statics read as values. The function-object lane (#7354 F1b, #7829, #7833) has every piece.
Per the foundations-first rule, the IR chooses its own representation here.

### Target structure (one concern per module)

1. **Contract**: `src/ir/program-source-signatures.ts` (new, split out of `program-source.ts`).
   `prepareSourceFunctionSignatures` dispatches over two producers: the existing function-declaration contract and a
   class-member contract (all-dynamic parameters; a dynamic result, or none for a setter, a constructor or a body
   with no `return <value>`). The split also shrinks `program-source.ts` (1,770 lines) instead of growing it.
2. **Body**: `src/ir/program-source-units.ts`. `lowerUnitOnce` takes a member declaration as it is
   (`lowerFunctionAstToIr` already accepts methods, accessors and constructors). An implicit constructor has no body:
   the class value's constructor trampoline returns `undefined` without a unit call, so no synthetic AST.
   `from-ast.ts` gets two seam changes, not new arms: `isCtor` means "has a class shape" (the ordinary pipeline's
   `_init` path), and `bindEntryThis` applies to every receiver-binding function (`isReceiverBindingFunction`) that
   the code-strictness contract gives an `ambientThisStrict`, not only to `FunctionDeclaration`.
3. **Value**: `src/ir/class-values.ts` (new). ClassDefinitionEvaluation (§15.7.14) of a class whose definition
   evaluates nothing (#7488's select refusal keeps the rest out). Input: the class node and its member units; output:
   the constructor's dynamic value. It owns the member walk, the property keys (literal computed keys included), the
   descriptor words and the order of definition.
4. **Function objects**: `src/ir/function-declaration-values.ts`. The trampoline and the object init are generalised,
   not copied: `FunctionDeclarationUnit` becomes a `SourceCallableUnit` (any function-like declaration or a class,
   with `kind: "function" | "class-constructor" | "method"`), and `emitFunctionDeclarationObject` / `liftTrampoline`
   serve a declaration's value and every class member. `emitFunctionObjectInit` (`function-object-lowering.ts`) learns
   the class-constructor kind: constructor flag set, `prototype` non-writable, [[Call]] throws a TypeError
   (`isConstructorFunction` stays the one predicate).
5. **Home and export**: `function-declaration-values.ts` and `module-init-plan.ts`. A class declaration's binding is a
   startup binding in declaration order (`let`-like, with TDZ, initialized at the class statement, not hoisted like a
   function's), through the same `functionValueBindings` / `moduleInitDynamicHome` pair, not a parallel list.
   `functionDeclarationsReadAsValues` becomes `declarationsReadAsValues` and covers class declarations;
   `exportsAsValue` answers yes for a class (a class has no primitive signature), so `export class C`,
   `export default class` and `export { C }` follow #7829/#7833's carrier export with no new export code. The
   `class-export-unsupported` arm of `classRefusal` (`prepared-select-refusals.ts`) is deleted; the
   `class-definition-evaluation` arm stays.
6. **Evaluation order**: the class definition is a module-init evaluation of the Prepared path only, through a
   Prepared-only population (project-lead decision 3 below). It is not a shared evaluation entry, so the ordinary
   pipeline's plan readers (`reconcileIrModuleInitPlan` and others) see no new kind and need no new branches.
   `collectModuleInitPopulation` itself does not change (the ordinary pipeline shares it; gc output stays
   byte-identical).
7. **Presentation**: `src/compiler/ir-program-presentation.ts`. A class member unit joins as a `slots: "none"`
   declaration and a class declaration is the global witness of its home, next to the function-declaration arms,
   through one "source callable without a slot" predicate shared with item 4.
8. **Program facts**: `source-dynamic-contracts.ts` / `source-plain-objects.ts`. A class counts as a function value
   (`functions`), and a class member counts for `closuresBindReceivers`, through the predicate of item 2.

### What it reuses, and the duplication it removes

- Reuses: `lowerFunctionAstToIr` for every member body (the one seam shared with the ordinary pipeline);
  `liftFunction`, `emitFunctionObjectInit`, `IR_DYN_CALL_BOX_FN`, `moduleInitDynamicHome`, the carrier export,
  `js.object.define-data` / `js.object.define-accessor` with `DESCRIPTOR_WORD`, `propertyKeyFunctionName` and
  `ownFunctionName` (which already names methods and accessors), `classDefinitionExpressions`.
- Not reused, on purpose: `IrClassShape`, `buildIrClassShapes`, the integration loop's class-member arm and
  `lowerImplicitConstructorAstToIr`: the closed-struct representation the Prepared path does not take. #3522's
  class-unit lowering lives on that representation, so there is nothing to share beyond `lowerFunctionAstToIr`.
- Removes: the second trampoline the unlock had to write (item 4 keeps one); the function-only special cases in
  `prepareSourceFunctionSignatures`, `lowerUnitOnce` and the presentation join become per-kind dispatch; the
  `class-export-unsupported` refusal.

### Ordering

1. Instance and static methods, the constructor and the implicit constructor, top-level declarations and class
   expressions: the unlock's scope, ~190 rows by estimate.
2. Accessors, instance and static. Static members need the native realm to define a property on a function object's
   own bag (`js.object.define-data` / `-accessor` take an ordinary object only today: the unlock's 3 runtime fails and
   its enumerable statics). That is a realm change, sized when step 1 lands.
3. Literal computed keys, the class's inner name binding, TDZ of the outer binding, class declarations inside
   functions, `export class`.

### Project-lead decisions (2026-12-06)

1. **#7838 goes first**, as the enabler in front of ~4,500 rows (foundations before slices). Another lane takes the
   census and plan of the generator foundation on function-generator rows in parallel. This design **must not rule
   generators out**: a generator or async member must be able to take the same value path once that foundation lands.
2. **Static members on function objects** are part of step 2. The realm change has one user and is gated so that
   nothing else changes.
3. **No shared evaluation entry.** The class definition goes through a Prepared-only population, so the
   ordinary-pipeline readers and gc output stay untouched with no new branches. If a reviewer shows that sharing the
   entry removes a real duplicate, it goes back to the project lead.
4. The direct-call test (Risks, "Receiver flow") stays.

Delivery: one held PR per step, one child issue each, with #7838 as the parent that lists them. Each PR gets a fresh
adversarial review against the IR quality rule, gc A/B, `check:prepared-bytes`, Node 25, and acorn M1 and M2.

5. **(2026-12-06, on #7840's review) A class [[Call]] without `new` is refused at select, with documented holes.**
   A class constructor can run without `new` only through a computed `constructor` key or a reflective read with a
   variable key; those programs can give a wrong result instead of a TypeError until #7844 lands (CE → at worst fail,
   never pass → fail). Refusing every computed key instead costs all of step 1's yield (99 → 0 of the 4,538 class
   rows: the harness's `b[i]`). Each hole is pinned by a test that #7844 flips. **#7844 (the new.target protocol)
   comes right after #7840**, ahead of #7841 and #7842.

Children, in delivery order: #7840 (step 1), #7844 (new.target protocol; closes the step-1 holes), #7841 (step 2),
#7842 (step 3).

### Related walls, named and not owned

- Generator and async methods (half the sample): the generator foundation on the standalone Prepared path.
- Private names (`#x`), class fields (instance and static), static blocks: one issue each, on top of this one.
- `extends` evaluated at definition (601 in the census), computed keys that run code (113), decorators (11): the
  `class-definition-evaluation` select refusal (#7488) stays.
- Parameter patterns, defaults and rest in any function: the binding-pattern producer.
- The ordinary pipeline's class components (#3522, #7243) and the JS-host nested-class pairs (#7055): no shared code
  path, no change there.

## Acceptance

- Correctness: on the 243-row sample, at least 10 pass and no pass → not-pass; on a full standalone IR run, no row
  regresses and no ES5 edition row is lost (`check:edition-ratchet`); JS-host (`gc`) output byte-identical
  (equivalence gate). Probes against node: method and static calls, `new`, `this` in members, `name` / `length`,
  method enumerability, `C.prototype.constructor === C`, `C()` without `new` throws a TypeError.
- Export: `export class C`, `export default class` and `export { C }` present as the carrier global, as #7833's tests
  do for functions.
- Code quality: one trampoline for every source callable (no second copy); each new module within its size budget,
  with no `loc-budget-allow:` / `func-budget-allow:` grant; `prepareSourceFunctionSignatures` dispatches by kind
  instead of growing an `if`; no change to `collectModuleInitPopulation` or to any ordinary-pipeline class file; every
  adversarial-review finding fixed or rebutted in the PR body.

## Risks

- **Static members** depend on a realm change (define on a function object). Until it lands, step 1 refuses static
  accessors by name instead of failing at run time, and a static method's enumerability is wrong.
- **Receiver flow**: a member reads `this` through `dyn.current_this`, which the dispatcher installs. A member unit
  must never be the target of a planned direct call (it would run with a stale receiver). To verify, and pin with a
  test: `prepareSourceDirectCalls` must not plan one once member units have signatures.
- **Implicit-constructor units** exist only for some classes (a root support unit when nothing else owns it): the
  value producer must take both shapes, as the unlock did.
- **Startup binding ordinals**: the unlock used an out-of-band ordinal. The real binding takes its place in
  declaration order, which shifts later ordinals in a file with classes (Prepared plans only).
- **Population drift**: the Prepared population differs from `collectModuleInitPopulation` by the class statements;
  `program-startup-proof.ts` and the source-map preflight read the population and must read the same list.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-12-06. The open points above are unchanged.
