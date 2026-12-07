---
id: 7841
title: "Prepared whole-program path: class static methods as properties of the class's function object"
status: in-progress
created: 2026-12-06
updated: 2026-12-07
priority: high
feasibility: medium
reasoning_effort: max
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7838
assignee: ttraenkler/L7711
depends_on: [7844]
related: [7840, 7844, 7842, 7488, 7354]
---

# Prepared whole-program path: class static methods

Child of [#7838](7838-prepared-classes-as-values.md), after [#7840](7840-prepared-class-values-methods.md) (classes as
values) and [#7844](7844-prepared-new-target-protocol.md) (the new.target protocol and the member-unit trampoline).
Branched from #7844 step B (PR #7929, head `3b5d094414`); merges `main` in once #7929 lands.

## Problem

On the Prepared path a class is a function object over its constructor unit, and each prototype method is a function
object over its own unit, defined on `prototype` (`emitClassValue`, `src/ir/class-values.ts`). A `static` member is
refused at select (`memberRefusal`, `src/ir/prepared-class-refusals.ts`: "a static method (#7841)"), so every class with
one is a compile error, whatever else it holds.

## Measured census

- **Head:** #7844 step B, `3b5d094414` (2026-12-06).
- **Command:** `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=<list> pnpm run test:262`.
- **Lists:** #7840's two class lists: `cls-all` (4,538 rows) and `class-other` (5,419 listed, 5,185 run).
- Static member kinds come from a TypeScript AST scan of each refused file. Results are kept out of the repo.

| List | Rows | pass | fail | compile_error | skip | First refusal "a static method (#7841)" |
|---|---|---|---|---|---|---|
| `cls-all` (run 2026-12-06 22:16 UTC) | 4,538 | 102 | 1 | 4,435 | 0 | **1,879** |
| `class-other` (run 2026-12-06 22:27 UTC) | 5,185 | 1,559 | 34 | 3,579 | 13 | **815** |

The #7844 table's "static method (#7841): 30" counted only the 62 unlocked rows; the list-wide wall is 2,694 rows.

What the 2,694 rows hold besides a static method (each row counted once, by its set of static member kinds):

| Static members of the file | `cls-all` | `class-other` |
|---|---|---|
| a static generator (with or without a static method) | 503 | 483 |
| a static accessor and a static generator | 708 | 0 |
| a static method only | 322 | 218 |
| a static accessor and a static method | 238 | 0 |
| a static async method (± method / generator) | 82 | 71 |
| a static field (± method / generator / async) | 24 | 41 |
| no static member in the source (the refusal is in the harness's class) | 2 | 2 |
| a static block | 0 | 0 |

**Scratch unlock** (the refusal removed, static methods defined on the class; never committed; runs 2026-12-06 22:39
and 22:45 UTC):

| List | pass | fail | compile_error | pass → not-pass |
|---|---|---|---|---|
| `cls-all` | 116 (+14) | 2 (+1) | 4,420 | 0 |
| `class-other` | 1,559 (±0) | 34 | 3,579 | 0 |

The next walls of the 2,694 rows, first error after the unlock:

| Next wall | `cls-all` | `class-other` | Owner |
|---|---|---|---|
| a private name | 988 | 61 | private names |
| a generator method (static generators included) | 530 | 501 | generators |
| a parameter list that is not simple | 178 | 178 | parameter patterns |
| an async method | 64 | 50 | async |
| a field | 32 | 0 | fields |
| a member without a unit of its own (nested class) | 9 | 25 | #7842 |
| a computed key / `super` / `arguments` beyond length | 20 | 0 | existing refusals |
| module-init walls, not class-specific (nested `var`, binding patterns, `Symbol`, `for-of` shapes, catch patterns) | 42 | 0 | — |
| an accessor (#7841) | 1 | 0 | this issue's follow-up |
| a static method named `constructor` (`grammar-static-ctor-{meth,async-meth}-valid.js`; the scratch run reached a build-time `C.constructor` read gap, see review finding 1) | 2 | 0 | refused at select since review round 1 |
| an object-literal accessor inside a static method ("closure must have a return type annotation") | 1 | 0 | pre-existing: the instance twin fails the same way on the base |
| **pass** | **14** | 0 | |
| fail: `class/definition/methods.js` (`'prototype' in fn` aborts; also for a prototype method on the base) | 1 | 0 | `in` on a function object |

### Reading

- **Own yield is small: 14 rows.** The wall is wide (2,694 rows), but almost every row stops next at a generator, a
  private name or a parameter pattern: test262 writes its static-member tests mostly as generated families over those.
- **Static accessors are not the next wall** (1 row). 946 of the rows hold one, but behind a private name or a
  generator. They come with instance accessors, which share the refusal "an accessor (#7841)".
- **Static fields and blocks are not the next wall either** (24 + 41 rows hold a field, none a block).

## Design

§15.7.14 ClassDefinitionEvaluation step 29 runs ClassElementEvaluation of each element in order: a `MethodDefinition`
runs DefineMethodProperty (§10.2.8) on the **home object**, which is the prototype for a prototype method and the
class constructor F for a static one (§15.4.4 step 1). So a static method is the same function object over the same
member unit as a prototype method; only the object it is defined on differs.

Semantics, all inherited from the member-unit machinery unchanged:

- **The property:** a data property of the class's function object, `{ writable: true, enumerable: false,
  configurable: true }` (DefineMethodProperty, `METHOD_DESCRIPTOR`). A later member of the same name replaces it, in
  source order, as for a prototype method. A static `name` or `length` method replaces the function's own `name` /
  `length` (both configurable).
- **`this`** in a static method is its receiver: the class for `C.m()`, whatever `call` passes otherwise. The member
  unit binds its receiver at entry like any member (`ambientThisStrict`, `bindEntryThis`); nothing is class-specific.
- **`new.target`** is `undefined`: a method has no [[Construct]] (`isNewTargetObserver` holds only for a constructor
  or a constructor function), so `lowerEnvironmentRead` answers `undefined`. The same holds in a field initializer and
  a static block (#7844 protocol, step 6); those stay refused here.
- **Not a constructor:** `new C.m()` throws a TypeError: the method's function object is made without [[Construct]]
  (`constructorKindOf` of a `MethodDeclaration` is `none`), the same as a prototype method's.

### The one new piece: a define on a function object

`js.object.define-data` (the ordinary descriptor pack's define) takes an ordinary object only: its preflight throws
"Object.defineProperty called on non-object" for anything else. A function object's own properties live in an ordinary
object in its closure's `$bag`, which the builtin-function kernel's own-property roles reach (`bag` answers an
ordinary object itself, a function object its bag: `buildBuiltinFunctionSlotDefinition`). `Object.defineProperty`
already defines through the kernel's `defineData` (`objectStaticOperands`).

So the IR gets one new ordinary-object contract, `js.object.define-function-data(target, key, value, word) -> target`,
bound to the kernel's `defineData` (`native-source-objects.ts`, a `binds` row beside `js.object.delete`'s). No new
runtime body. Prototype methods keep `js.object.define-data`, so a class without a static member is byte-identical.

Rejected alternatives:

- `dyn.member_set` (`C.m = f`) is [[Set]], not DefineOwnProperty: the property would be enumerable, and a static `name`
  method would fail against the non-writable `name`.
- Building a descriptor object for `js.object.descriptor-define` per static method: one object allocation and four
  defines per method, for a word the caller already has.
- Rebinding `js.object.define-data` to the kernel: every program that defines on an ordinary object would change, and
  the kernel's dispatch would precede every ordinary define.

## Implementation Plan

### Target structure

| Module | Change | Reuses | Removes |
|---|---|---|---|
| `src/ir/class-values.ts` (`emitClassValue`) | The method loop picks the home: a static method's is the class's function object, defined through `js.object.define-function-data`; any other's is `prototype` through `js.object.define-data`. One loop, one call | `emitSourceCallableObject`, `sourceCallableUnit`, `METHOD_DESCRIPTOR`, `propertyKeyFunctionName` | — |
| `src/ir/prepared-class-refusals.ts` (`memberRefusal`) | The static-method refusal is deleted: a static method passes the same checks as a prototype method (computed key, private name, generator, async, `bodyRefusal`, `unitless`) | the existing member checks | the static-method line |
| `src/ir/runtime/ordinary-object-callables.ts`, `src/ir/runtime/contracts/manifest.ts`, `src/backend/wasmgc/resources/native-source-objects.ts` | The contract's declaration, its feature and provider ids, and its binding to the kernel's `defineData` | the kernel's own define | — |

- **No class-specific copy of the method path:** a static method's unit, contract (`classMemberContract`), trampoline
  (`liftTrampoline`), function object (`emitFunctionObjectInit`), receiver binding and presentation (`slots: "none"`)
  are a prototype method's, unchanged. Every predicate that already admits a `MethodDeclaration`
  (`isClassMemberDeclaration`) admits a static one.
- **Select, never withdraw.** The scratch unlock showed one build-time first error inside a class member that a static
  method makes reachable more often: `arguments.length` in a member ("arguments.length outside its function's entry
  prologue"), because a member unit takes no argument count (`functionArgumentsFrame` serves function declarations and
  expressions only). Today the select refusal covers only a use beyond `arguments.length`. It becomes **any**
  `arguments` use in a member (`ownArgumentsObjectUse(member) !== "none"`), which also closes the same withdrawal for
  prototype methods and constructors (a pre-existing #7844 gap: `class C { m() { return arguments.length; } }` fails at
  build on the base).
- **Off the lane, nothing changes.** A class off the standalone native lane is refused before its members are read
  ("is a value only where functions are objects"); on gc and wasi the Prepared path keeps that refusal, and the gc and
  wasi output is unchanged.

### Scope

- **In:** static methods (plain, synchronous, with a literal or identifier key).
- **Out, refused by name as today:**
  - static and instance accessors ("an accessor (#7841)"): they need accessor member units (a contract and a body
    producer for `class-*-getter` / `class-*-setter`), get/set pairing, `get x` / `set x` function names, and a
    define-accessor on a function object. Follow-up issue, with its own census: 1 row is next-walled on it today.
  - static fields and static blocks ("a field", "a static block"): they run code at the definition with `this` bound to
    the class, after the class binding is initialized (§15.7.14 steps 31–34), which reorders `lowerClassDeclaration`.
    Follow-up with instance fields.
  - static generator and async methods: refused as "a generator method" / "an async method", with their prototype
    twins.

### Tests (`tests/issue-7841-prepared-class-statics.test.ts`, the #7844 helpers)

- Against node: a static method's call, `this` (the class, and another receiver through `call`), `new.target`
  (`undefined`), its descriptor, `name` and `length`, `new C.m()` throws a TypeError, a static and a prototype method
  of the same name, a static method replacing `name` / `length`, duplicate static names (last wins), a static method
  that constructs its class (`new this()`, `new C()`), recursion through the class name, a class expression's static
  method, own-key order.
- Select: a static generator, a static async method, a static accessor, a static field and a static block keep their
  refusals; an `arguments.length` read in a member is refused at select.
- gc and wasi Prepared path: a class with a static method keeps the off-lane refusal.
- `tests/issue-7840-prepared-class-values.test.ts`: the "a static method" refusal row is removed;
  `tests/issue-7844-prepared-new-target.test.ts`: the `arguments` refusal text follows the rule.
- `tests/issue-3518-ordinary-object-callable-contracts.test.ts`: the new contract's row.

### Acceptance criteria

**Correctness**

- No pass → not-pass on `cls-all` and `class-other` against the base; at least the scratch unlock's 14 new passes.
- No build-time first error inside a class member on either list that the base did not have.
- gc byte-identical on the sample corpus (`scripts/byte-diff-corpus.mts`).
- Prepared gc and wasi A/B on a class sample: identical hashes and errors.
- `check:prepared-bytes`: unchanged (no program in its corpus has a static method).
- acorn M1 / M2: bytes and abort bodies unchanged.
- `check:ir-fallbacks`, typecheck, lint clean.

**Code quality**

- No new module, no new runtime body, no class-specific method path: the change to `emitClassValue` is the home
  choice inside the existing loop.
- `prepared-class-refusals.ts` shrinks or stays the same size: one refusal deleted, one widened in place.
- The new contract is one row in each of the three tables that list contracts, beside its siblings.
- No budget grant.

## Delivered (2026-12-07; `in-progress` until #7929 lands and `main` is merged in)

### As built

- `emitClassValue` (`src/ir/class-values.ts`) picks each method's home inside the existing loop: a static method is
  defined on the class's function object through `js.object.define-function-data`, any other on `prototype` through
  `js.object.define-data`. Same unit, contract, trampoline and function object for both.
- `js.object.define-function-data(target, key, value, word) -> target`: one declaration
  (`ordinary-object-callables.ts`), one feature and provider id (`contracts/manifest.ts`), one `binds` row to the
  kernel's `defineData` (`native-source-objects.ts`). No runtime body.
- `memberRefusal`: the static-method line is deleted. `bodyRefusal`: any `arguments` use in a member is refused
  ("an `arguments` use"), replacing "an `arguments` use beyond `arguments.length`".
- Static fields and static blocks keep a select refusal, but it is not the class rule's "a field" / "a static block":
  the module-init of a script holding one is refused first (`identity.ts`, "a class static block or static field
  initializer has no IR module-init lowering"). The test pins that refusal.

Deviation from the plan: `prepared-class-refusals.ts` grows by one line net (comment); its code shrinks by one line.

### Measurements

Final: base = #7844 step B's final head `3c949b4280` (a `git archive`); head = this branch `ca1ed9b2ad`, the merge of
`3c949b4280`. Runs 2026-12-07 01:14–02:50 UTC. A first run against `3b5d094414` / `168912a0c6` (2026-12-06 23:49 and
23:56 UTC) gave the same numbers in every row.

| Check | Base | Head |
|---|---|---|
| `cls-all` (4,538 rows) | 102 pass, 1 fail, 4,435 CE | **116 pass** (+14), 2 fail (+1), 4,420 CE; 0 pass → not-pass |
| `class-other` (5,185 rows) | 1,559 pass, 34 fail, 3,579 CE, 13 skip | identical, row for row |
| The 2,694 static-wall rows | refused "a static method (#7841)" | 14 pass, 1 fail, the rest at the next walls of the census table; none at a build-time error in a class member that the base lacks |
| gc byte-diff, sample corpus (default + wasi) | — | IDENTICAL: 2,226 binaries, 0 differ, 0 crash, 0 order-dependent |
| Prepared gc / wasi A/B (`cls-sample` 243 + every 10th static-wall row 270 + 4 probes, both targets: 1,034 rows) | — | identical hashes and errors |
| `check:prepared-bytes` (805 programs) | — | 0 differ |
| Acorn M1 (`--self-parse`) | 3,676,230 B, 0 abort bodies, 5,579 abort sites | identical |
| Acorn M2 (`--form module`) | 2,974,701 B, 0 abort bodies, 4,621 abort sites | identical |
| `check:ir-fallbacks` | — | OK |
| typecheck, biome lint | — | clean |

The new fail is `language/statements/class/definition/methods.js`: `'prototype' in desc.value` aborts at run time
(`__js_value_unsupported_at`). The base aborts the same way for a prototype method's function object, so it is the
`in` operator on a function object, not this change.

### Pre-existing gaps found (not fixed here)

- `arguments.length` in any class member withdrew at build ("arguments.length outside its function's entry
  prologue"); now refused at select. Taking it needs the member unit to receive the dispatcher's argument count.
- An object-literal accessor inside a member body withdraws at build ("closure must have a return type annotation"),
  for static and prototype methods alike (1 row).
- `(() => this)()` or an object-literal accessor inside a member body withdraws at build ("closure must have a return
  type annotation"), in static and prototype methods alike. Not a trivial select refusal: the condition is from-ast's
  closure-annotation rule (a typed TypeScript closure lowers), which a select rule would have to copy. Follow-up.
- `'prototype' in f` on a function object aborts at run time.

### Follow-ups

- Accessors, static and instance ("an accessor (#7841)"): accessor member units, get/set pairing, `get x` names, and
  a define-accessor on a function object (the kernel's `defineAccessor`, the same binding as here).
- Static fields and static blocks, with instance fields: the module-init refusal above, then the run of each
  initializer with `this` bound to the class after the class binding is initialized.

### Review round 1 (adversarial, at `4620e474dd`: REQUEST_CHANGES)

| Finding | Fix |
|---|---|
| 1 (blocker). `static constructor() {}` is a `ConstructorDeclaration` to TypeScript: with the static refusal gone it took the constructor branch and was never defined, a miscompile | Refused at select by name ("a static method named `constructor`") through the existing `isStaticCtorMethod` (`shared/class-syntax.ts`), before the constructor branch of `memberRefusal`. Lowering it as a method would need a key for a node without a name and a unit the inventory files as a constructor: not clean. Test row added. The 2 test262 rows the census put at a `C.constructor` read gap are these (`grammar-static-ctor-{meth,async-meth}-valid.js`); they are now refused at select |
| 2. The object-result analyses selected descriptor defines by `startsWith("js.object.define-")`, and `native-object-result-requirements.ts` read every define but `define-data` as an accessor | One table, `descriptorDefineKind` (`ordinary-object-callables.ts`), maps each define to the kind of property it writes (`define-function-data` → data); the five prefix tests in `native-object-result-requirements.ts` and `native-object-access-requirements.ts` read it. A test pins the table against the manifest |
| 3. The class object's externref was coerced inside the loop; a narrating comment on the contract | Hoisted beside `prototype` (`classObject`); the comment is one line on why the binding answers its target |
| 4. A third inline static predicate | `hasStaticModifier` moves from `codegen/ast-modifiers.ts` to `shared/class-syntax.ts` (re-exported, as its siblings are); `isStaticCtorMethod`, `emitClassValue`, and three private helper copies in the IR (`identity.ts`, `class-instance-initializers.ts`, `class-overrides.ts`) use it. The rest stay, as a follow-up cleanup: about 15 inline `StaticKeyword` checks in the IR (`select.ts` ×6, `integration.ts` ×4, `private-member-syntax.ts` ×2, `program-source.ts` ×2, `class-accessor-safety.ts`, `module-init-plan.ts`) and the codegen's four private copies (`ir-plain-implicit-constructors.ts`, `builtin-subclass-new-site.ts`, `class-field-layout.ts`, `program-abi-class-callable-planning.ts`) |
| 5. A history line in the refusals header | Dropped |
| 6. `(() => this)()` in a method fails at build | Not trivial at select (see "Pre-existing gaps"); follow-up |

Re-measured at `6a04360b84` against base `3c949b4280` (2026-12-07 UTC): `cls-all` 116 pass, 2 fail, 0 pass → not-pass
(the two static-`constructor` rows now refuse at select); gc byte-diff on the sample corpus IDENTICAL (2,226 binaries);
`check:prepared-bytes` 0 of 805 differ. Three `issue-3518-native-*` tests (getter-results, string-define-own,
string-own-keys) fail on the step B base `3c949b4280` as on this head: not this change.
