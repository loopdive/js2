---
id: 7844
title: "Prepared whole-program path: the new.target protocol (class [[Call]] throws, new.target as a value)"
status: done
created: 2026-12-06
updated: 2026-12-06
completed: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: max
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7838
assignee: ttraenkler/L7711
related: [7840, 7841, 7842, 7488, 7562, 7354]
---

# Prepared whole-program path: the new.target protocol

Child of [#7838](7838-prepared-classes-as-values.md), delivered right after [#7840](7840-prepared-class-values-methods.md)
(project-lead decision 5 of #7838). The parent's "Target structure" and decisions are binding.

## Problem

On the Prepared path `new C()` and `C()` enter the same native dispatcher, `js.closure.call:N`:

- `dynamicConstruct` (`src/ir/program/dynamic-function-operations.ts:111-198`) creates the object and then calls
  `irClosureMethodReference(args.length)` with the object as the receiver (lines 136-142).
- A call through a value does the same with `undefined` as the receiver (`nativeClosureCall`,
  `src/ir/function-object-lowering.ts:690`).

Nothing tells the callee which of the two it is. So:

- a class constructor cannot throw the TypeError that §10.2.1 step 2 requires on [[Call]];
- `new.target` has no value. Today from-ast has no arm for it: "unsupported expression kind MetaProperty"
  (`src/ir/from-ast.ts:5393`), which is an abort body at run time.

#7840 therefore refuses at select (`src/ir/prepared-class-refusals.ts`, code `class-value-unsupported`):

- every use of a class binding other than `new C()` or a read of `prototype` / `name` / `length` (`valueUse`, lines
  181-187; `isConstructOrMemberRead`, 310-325);
- every `constructor` key read, `"constructor"` string and `constructor` destructuring in a program with a class value
  (`programKeyRefusal`, 327-393);
- a member that reads `new.target` (`newTargetRead`, 298-308).

Known holes: a key built at run time (`C.prototype[k]()` and two other forms) runs the constructor without `new`. They
are pinned in `tests/issue-7840-prepared-class-values.test.ts:213-236`.

## Measured census

Unless a row says otherwise:

- **Head:** #7840's branch `242db2eae6` (2026-12-06).
- **Command:** `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=<list> pnpm run test:262`.
- **Lists:** #7840's two class lists. `cls-all` is the 4,538 rows #7838 counted. `class-other` is every other test262
  file that holds `class`: 5,419 listed, 5,185 run.
- **Static counts:** a TypeScript AST scan of the worktree's vendored test262 tree, joined with the nightly full IR
  standalone run (run 47597937260, head `aabc9132`, test262 `b363f29d`, 2026-12-06 02:39 UTC).

Results are kept out of the repo.

### Results by list

| List | Rows | pass | fail | compile_error | skip |
|---|---|---|---|---|---|
| `cls-all` (run 2026-12-06 12:32) | 4,538 | 99 | 1 | 4,438 | 0 |
| `class-other` (run 2026-12-06 12:49) | 5,185 | 1,554 | 34 | 3,584 | 13 |

`class-other` is identical, row for row, to #7840's round-2 run of the same list.

### Census

| | What | Rows | Source |
|---|---|---|---|
| (a) | Refused with a #7844 detail, the first refusal | **126** | head runs |
| | ‒ a class used as `extends C`'s heritage (the #7844 rule fires first; behind it is #7488's extends refusal) | 64 | |
| | ‒ a class expression stored (`x = class {}`, `x ||= class {}`, a destructuring default, a property value) | 31 | |
| | ‒ a `constructor` key read | 7 | |
| | ‒ an argument (`verifyProperty(C, …)`, `new Proxy(class {}, {})`, …) | 6 | |
| | ‒ a bare call `C()` | 6 | |
| | ‒ `typeof` / `delete` | 5 | |
| | ‒ a read of another key (`C.hasOwnProperty`) | 3 | |
| | ‒ an array element, `instanceof`, a bare read | 4 | |
| | ‒ a member that reads `new.target` | 0 | every such row is refused earlier: generator, async or private member, or extends |
| | **Scratch unlock of the 62 non-heritage rows** (the three refusals removed, no TypeError; never committed; run 2026-12-06 12:57) | **7 pass**, 1 fail, 54 CE | |
| | Next walls: static method (#7841) | 30 | |
| | Next walls: `super.x` without a home object | 4 | |
| | Next walls: parameter patterns | 4 | |
| | Next walls: nested class with no unit (#7842) | 2 | |
| | Next walls: logical-assignment statement shape | 3 | |
| | Next walls: `Symbol` / `Proxy` / native map, built-in globals | 6 | |
| | Next walls: an extends behind a read | 2 | |
| | Next walls: singletons (`Object.getPrototypeOf`, a `let` without initializer, `arguments` beyond `.length`) | 3 | |
| | The 1 fail: `built-ins/Function/internals/Call/class-ctor.js` (`C()` lowers as a planned direct call: "direct call to "C" has no exact AST-site plan") | | |
| (b) | Test files that read `new.target` (static; 118 files mention the text, most of the rest only in strings) | **74** | AST scan |
| | ‒ nightly status of the 74 | 13 pass, 7 fail, 42 CE, 12 absent (`staging/sm`) | |
| | ‒ in a class member (constructor, method, accessor, field) | 15 | all CE or absent: body producer, extends, generator or async |
| | ‒ in a plain function declaration or expression | 42 | 10 pass (assignment-target early errors), 7 fail, 15 CE, 10 absent |
| | ‒ in a generator or async function | 15 | all CE: the generator and async foundations |
| | ‒ through an arrow | 16 | |
| (c) | Rows that need a class [[Call]] to throw (static, syntactic: a class binding called bare, through `call` / `apply` / `bind`, or as a tag; **a lower bound**) | **10** | AST scan |
| | ‒ behind an `extends` | 7 | |
| | ‒ reachable without one | 1 (`class-ctor.js`, the unlock's fail) | |
| | ‒ absent from the nightly | 2 | |
| (d) | Rows where a function constructor's `new.target` matters | **7 fail** today | nightly |
| | ‒ the MetaProperty abort: `new.target/{asi, value-via-call, value-via-new, value-via-fpcall, value-via-fpapply}.js` | 5 | |
| | ‒ `arrow-function/lexical-new.target{,-closure-returned}.js` | 2 | also blocked by "closure params must have annotations" |
| | ‒ through `Reflect.construct` with a `newTarget` (196 files call `Reflect.construct`; 9 read `new.target` in source code) | 9 | gated on `Reflect` as a value ("identifier Reflect is not in scope") |
| (e) | Class rows gated on `extends` (#7488 `class-definition-evaluation`) | **726** | head runs |
| | ‒ first refusal | 662 | |
| | ‒ masked by the #7844 heritage rule | 64 | |
| | ‒ extends a built-in (the built-in-globals and derived-built-in work) | 371 | static |
| | ‒ extends a source class or function | 294 | static |
| | ‒ extends an expression | 56 | static |
| | ‒ `extends null` | 7 | static |
| | ‒ no other named wall (no field, private name, accessor, static, generator, async, computed key, super property or built-in) | **88** | static |
| | ‒ the only other wall is `super.x` | 16 | static |

### Reading

- **Own yield is small.** About 8 rows (estimate): the unlock's 7, plus `class-ctor.js` once a class callee lowers as a
  value call.
- **The value is structural.**
  - It deletes three #7840 refusal families (about 150 lines) and closes the three holes.
  - It unmasks 64 extends rows.
  - It is the mechanism `super()` and `Reflect.construct` need. `extends` / `super` over a source class has a static
    ceiling of 88–104 rows, an estimate that needs its own unlock.
- **Function `new.target` adds about 5 rows** (estimate, the `value-via-*` family).

## Project-lead decisions (2026-12-06)

1. **Zero cost on [[Call]], and no hidden contract.**
   - The slot records the callee that `new` dispatched to.
   - A constructor entry takes the slot only if the recorded callee is itself (one `ref.eq`), and it always resets the
     slot.
   - A stale record can therefore never be read as `new.target` by a different callable. The one remaining case (the
     same callee, with a throw between publish and take) is closed at a single point: see "The protocol", step 5.
   - The slot leaves room for `Reflect.construct` and `super()` (a callee and a separate newTarget) without building
     that part now.
   - No policing tests per non-constructor arm. One test pins that a stale record cannot leak.
2. The "more than one source" class refusal is lifted in #7842, not here.
3. **Two PRs: A, then B** (the step split below).
4. #7841 (statics) comes after #7844.

## Design

### Candidates

| | (1) Extra closure-call ABI parameter | (2) A separate [[Construct]] entry per callable | (3) A realm slot, keyed by callee (chosen) |
|---|---|---|---|
| Shape | Every lifted closure and the dispatcher take `newTarget` | A second funcref (struct field or bag) and a `js.closure.construct:N` dispatch over it | `new` records its callee in a global; the callee's entry takes it if the record is itself |
| Cost to ordinary calls | One extra operand at every call site and in every closure signature | None | **None**: no [[Call]] route reads or writes the slot |
| gc output | Untouched (Prepared-only) | Untouched | Untouched |
| `check:prepared-bytes` | Every program with a closure changes: every closure type changes, and the dispatcher matches arms by `funcTypeIdx` (`closure-method-body.ts:125-145`) | Every program with a function object changes: a second trampoline per constructor, a second dispatch chain per arity | Only programs with an observer change: a class value (step A) or a `new.target` read (step B) |
| Generators and async | Fine | Fine | Fine: no [[Construct]], so `new.target` is the constant `undefined`; nothing takes in a resumed body |
| `Reflect.construct`, `newTarget !== F` | Natural | Natural | A second field published with the callee (below) |
| Derived classes, `super()` | Natural | Natural | `super(…)` publishes the parent as the callee and the derived `new.target` as the second field |
| Arrows | Capture the entry value | Same | Same: an entry binding that arrows capture, like `this` |
| Class [[Call]] throws | The trampoline tests the parameter | Statically: the [[Call]] entry is a throw | The class trampoline's take does not match, so it throws |
| Blast radius | Core IR (`IrClosureSignature`), every call lowering, every dispatcher | Closure layout, `init-function`, dispatcher, trampolines | Two fixed callables, one global, the dispatcher boundary's catch path, one IR instruction |

**Chosen: (3).** Reasons:

- **The pattern already exists.**
  - The dispatcher carries out-of-band call state in realm globals: `__current_this`, `__argc`, `__extra_args`
    (`src/backend/wasmgc/resources/native-invocation.ts:266-276`).
  - The argument count has publish and take callables (`buildPublishArgcBody` /
    `buildArgumentsCountBody`, `src/runtime/wasmgc/values/closure-invocation-bodies.ts:345` / `:304`).
  - Reservation is gated on uses (`native-invocation-requirements.ts:381-384`).
  - The slot reuses all three.
- **Nothing on [[Call]] changes.** Only `new` writes the record, and only an observer's entry reads it. `call:N`,
  `apply-vector`, the built-in caller, bound functions, the realm's accessor calls and planned direct calls are
  untouched.
- **Matching by identity makes stale state harmless, not merely rare.** A record is the callee's own closure struct,
  compared with the entry's own `__self` (the same object: the dispatcher passes `any.convert_extern(callee)` cast to
  the self type, `closure-method-body.ts:228-230` with `closure-invocation-bodies.ts:396-397`).
- **It does not mirror legacy.**
  - Legacy stores an i32 class id (`__new_target_classid`, `src/codegen/new-target.ts:65`) and maps it back by dispatch
    (`src/codegen/expressions/new-target-value.ts`). The IR records the object itself.
  - Legacy's arrow snapshot (`NEW_TARGET_LEXICAL_LOCAL`) becomes an ordinary captured entry binding.

### The protocol

1. **Slot.**
   - Step A: one global, `__construct_callee: (ref null eq)`, beside `__argc`.
   - Its index lives on `ClosureInvocationState` (`closure-method-body.ts:30-36`), the dispatcher's own state, not on
     `ClosureArgumentState`.
   - **Gate:** a program-level flag `observesNewTarget`, computed in `receiverBindings`
     (`source-dynamic-contracts.ts:703-730`) beside `closuresReadArgumentsEntry`. It is set when the program has an
     observer: in step A a class value, in step B also a function with [[Construct]] that reads `new.target`.
   - The flag gates both the publish (through `b.program` in the legalization) and the reservation (the callables'
     uses), so `check:prepared-bytes` changes only in programs with an observer.
   - **Room for later:** `Reflect.construct` and `super()` add a second global, `__construct_new_target` (externref),
     published together with the callee. The match stays on the callee (the entry being entered); the value returned
     on a match becomes the second field. Until then the value on a match is the callee itself, because `new C()` has
     NewTarget = C (§13.3.5.1.1 step 7).
2. **Publish.**
   - Where the gate holds, `dynamicConstruct`'s `construct` arm (`dynamic-function-operations.ts:124-152`) calls
     `js.closure.publish-construct(callee)` as the last instruction before `call:N` (lines 136-142).
   - That is after `prototype` is read, the object is made and every argument is evaluated, so a nested `new` cannot
     overwrite the record.
   - Only that arm publishes. The not-a-constructor, built-in and bound arms throw or abort first.
3. **Take: a pure read.**
   - `dyn.new_target(self)` has no mode and no message operand. It is legalized to `js.closure.take-new-target(self)`,
     which reads the record, compares it with `self` (`ref.eq`), resets the record to null, and answers the callee as a
     dynamic value on a match, `undefined` otherwise.
   - It is emitted only at the entry of an **observer**, chosen statically: no run-time constructor bit is read.
     - Step A: every class trampoline (`ts.isClassLike`).
     - Step B: also a function that reads `new.target`, itself or through an arrow, and has [[Construct]]
       (`isFunctionConstructor`, `function-object-lowering.ts:159`, exported for this; `constructorKindOf` stays
       private).
   - A non-observer never reads the record. A record it leaves behind matches no one else, and the next publish
     replaces it.
4. **Class [[Call]].**
   - The class trampoline's take is its **first instruction**. It then tests for `undefined` (`emitTagTest(…,
     JS_TAG_IDS.Undefined)`) and throws through the **existing source path of `throw new TypeError(m)`**:
     - `lowerRealmIntrinsicRead("TypeError")` (`function-object-lowering.ts:527`);
     - `emitDynConstruct` with the message `Class constructor C cannot be invoked without 'new'`;
     - `emitThrow` (`builder.ts:2131`);
     - legalized by `dynamic-error-constructors.ts`.

     No flag on `dyn.new_target` is needed. The cost: a class program's realm holds %TypeError% (the class rule adds
     `TypeError` to the realm families the program fact reports, `source-dynamic-contracts.ts:605-608`).
   - The check is in the trampoline because an implicit constructor has no unit (`sourceCallableUnit`,
     `function-declaration-values.ts:255`), and because §10.2.1 step 2 throws before any parameter default runs.
5. **The one remaining case: the same callee, a throw after publish and before its entry.**
   - **The window.** It runs from the publish to the trampoline's first instruction, inside `call:N`
     (`buildNativeClosureMethodDefinition`, `closure-method-body.ts:152-232`).
   - **Before the `try_table`**, the boundary only copies three globals into locals (`closure-method-body.ts:103-108`).
     That cannot throw.
   - **Inside it**, everything that can throw before the callee runs unwinds through the boundary's catch body
     (`closure-method-body.ts:117`, `body: [...restore(), throw]`): the failure arm's TypeError (lines 56-77) and an
     argument conversion (`closure-argument-bodies.ts`, e.g. `toBigInt`).
   - **That catch body is the single point.** In a program that publishes, it resets the record to null before the
     rethrow. The reset is **not** in `restore()`, which also runs on the normal return (line 121). It therefore runs
     only on the exception path, and normal calls pay nothing. A trap (stack exhaustion) is not caught by the module's
     tag and ends the program.
   - **Hence a later plain `C()` cannot see a stale `C`:**
     - on success, C's first instruction took and cleared the record;
     - on a throw before it, the catch body cleared the record;
     - in any other state the record names a different callee (or nothing) and does not match.
   - The failure arm is also unreachable for a published callee: `js.object.is-constructor`
     (`dynamic-function-operations.ts:156`) admits only source closures, and each has an arm. The reset does not rely
     on that.
6. **Read (step B).**
   - `new.target` is a scope binding the entry sets beside `this` (`bindEntryThis`, `src/ir/this-binding.ts:25`):
     §9.1.1.3 keeps [[ThisValue]] and [[NewTarget]] side by side. Arrows reach it through the scope.
   - **`undefined`** in a method, an accessor, a generator, an async function, a class field initializer and a static
     block. None has [[Construct]]: a field initializer and a static block run as methods of the class (§15.7.10,
     §15.7.11 ClassStaticBlockDefinitionEvaluation), whose [[NewTarget]] is undefined.
   - A top-level function declaration's unit has no `__self`. Its trampoline takes and passes the value as the unit's
     leading parameter; direct callers pass `undefined` (step B's table).

## Implementation Plan

### Admitted rows' next walls, by phase (refuse at select, never withdraw)

Removing `valueUse` admits the 62 unlocked rows. The scratch unlock (run 2026-12-06 12:57) classified by the stage of
each first error: `IrUnsupportedError.stage`; `demoteToLegacy` is `"build"`
(`src/shared/contracts/ir-preparation-errors.ts:63`); a legalization gap is build-time too. Class-free twins were
compiled on the #7840 head (scratch probe, 2026-12-06) to tell class-specific walls from general ones.

| Stage | Wall (first error) | Rows | Class-specific? | Step A action |
|---|---|---|---|---|
| select | static method (#7841) | 30 | — | none |
| select | extends (#7488) | 2 | — | none |
| select | nested class without a unit (#7842) | 2 | — | none |
| build | `super` in a member: "super used with no class 'this' binding" (`from-ast.ts:7388`), "unsupported expression kind SuperKeyword" (`from-ast.ts:5393`) | 4 | **yes**. #7840 already withdraws here today: `class C { m() { return super.toString; } } new C().m();` fails at build on the #7840 head | **New select refusal** in `memberRefusal`: "uses `super`" (owner: the home-object and extends work) |
| build | parameter pattern in a member: "binding pattern is not flat", "array destructuring source is not a recognisable vec" | 4 | **yes**, also on the #7840 head (`class C { m([a]) {} }`) | **New select refusal**: a member whose parameter list is not simple. Reuses the simple-parameter test of `sourceDynamicClosureSignature` (`source-dynamic-contracts.ts:271-277`), extracted as `hasSimpleParameterList`; no second copy |
| build | `arguments` beyond `.length` in a member (`arguments-object.ts:127`) | 1 | **yes** | **New select refusal**: `ownArgumentsObjectUse(member) === "other"`, the predicate `refuseArgumentsObjectUse` reads |
| build (abort site) | `C()` as a planned direct call (`from-ast.ts:7815`) | 1 fail | **yes** | Removed by step A itself: a class callee lowers as a value call |
| build | module-init walls: `Symbol` (3), `Proxy` (1), native `Map`/`Set` storage (2), `Object.getPrototypeOf` gap (1), `x ||= …` statement shape (3), `let` without initializer (1) | 11 | **no**. The class-free twins fail identically on the #7840 head: `value ||= function () {}`, `Symbol('x')`, `new Map()`, `Object.getPrototypeOf(new F())`, `let x;` | None: these walls are pre-existing for every Prepared program and are not a class unit's withdrawal |

- The three new member refusals also turn #7840's existing build-time walls on admitted classes (#7840's result:
  ~170 parameter-pattern rows) into select refusals. Step A re-measures `cls-all` for that.
- **Rule for the PR:** any build-time first error that the re-run shows in a class member or class value gets a select
  refusal, or the PR keeps the matching #7840 refusal for that form.

### Step A (PR 1): the slot and class [[Call]]

**Adds**

| Module | Function | What | Reuses |
|---|---|---|---|
| `src/ir/source-dynamic-contracts.ts` | `receiverBindings` (703-730), the resolver | `observesNewTarget`: the program has a class value | The single function-like walk, beside `closuresReadArgumentsEntry` (line 718) |
| `src/ir/core/closure-invocation-callables.ts` | `FIXED_KINDS` | `IR_CLOSURE_PUBLISH_CONSTRUCT`, `IR_CLOSURE_TAKE_NEW_TARGET` | The fixed-kind table |
| `src/ir/program/native-invocation-requirements.ts` | requirement builder (381-384) | `publishConstruct`, `takeNewTarget` from `uses` | The `publishArgc` / `argumentsLength` derivation |
| `src/runtime/wasmgc/values/closure-invocation-bodies.ts` | `buildPublishConstructBody`, `buildTakeNewTargetBody` | Store the record; `ref.eq`, reset, answer | Beside the argc pair |
| `src/runtime/wasmgc/values/closure-method-body.ts` | `ClosureInvocationState` (30-36); `buildClosureInvocationBoundary`'s catch body (line 117) | Optional `constructCallee` index; reset before the rethrow, only in the catch body | The existing catch |
| `src/backend/wasmgc/resources/native-invocation.ts` | `reserveNativeInvocationResources` (226), the fill | The global and the two functions under the requirement | `receiver` / `publishArgc` gating |
| `src/ir/core/nodes.ts`, `builder.ts`, `runtime/verify.ts`, `lower-generic.ts` | the `dyn.*` tables | `dyn.new_target { self }`, a pure read | The `dyn.arguments_length` row in each table |
| `src/ir/program/dynamic-function-operations.ts` | `dynamicConstruct` (111); `dynamicNewTarget` | The gated publish; the take | `closureCall` |
| `src/ir/lifted-helper-function.ts` | `liftFunction` (39) | `fill` also receives the `__self` value that line 50 adds | No new lifting helper |
| `src/ir/function-declaration-values.ts` | `liftTrampoline` (391) | A class takes first, tests for `undefined`, throws | The one trampoline; the source `throw new TypeError` path (protocol, step 4) |
| `src/ir/function-declaration-values.ts` | `declarationsReadAsValues`'s symbol filter (150-154) | A top-level class called by name gets a home. `readsValue` (shared and syntactic) is unchanged: callee reads of a class symbol are collected and admitted at the filter. | The existing filter |
| `src/ir/prepared-class-refusals.ts` | `memberRefusal` (233) | `super`, a non-simple parameter list, `arguments` beyond `.length` | `hasSimpleParameterList` (extracted), `ownArgumentsObjectUse` |

**How `C()` reaches the trampoline:**

- An arity-matching `C()` in the builder that holds the value goes through `staticValue` → `lowerClosureCall`
  (`from-ast.ts:7769-7772`).
- Otherwise it goes through `lowerBindingCall` (`function-object-lowering.ts:550`).
- Both call the closure's function with `__self`, so the take does not match and the class throws.

**Deletes** (`src/ir/prepared-class-refusals.ts`), **99 code lines** plus the module comment's #7844 paragraph:

- `valueUse`;
- `isConstructOrMemberRead`;
- `CLASS_VALUE_KEYS`;
- `programKeyRefusal`, `isConstructorKeyLiteral`, `destructuresConstructor`, `isAdmittedElementKey`,
  `isComparedOrRead`;
- the `isStrictEqualityOperator` import;
- the use check at the end of `classRefusal`;
- the key check in `classValueRefusal`.

The `export default C` → `class-export-unsupported` mapping stays (#7842).

**Keeps:** `newTargetRead` (step B removes it), and the multiple-source refusal (#7842).

**Tests**

- The three hole tests (`issue-7840-prepared-class-values.test.ts:213-236`) flip to "throws a TypeError".
- The 15-row use-refusal table (lines 96-133) becomes a run-time table checked against node:
  - a call form throws a TypeError;
  - a store, an argument or a comparison answers node's value.
- The implicit constructor throws before an argument's `valueOf` runs.
- **Stale record:** after `new F()` of a non-observer F (which leaves F recorded), `C()` throws and `new C()`
  succeeds. A backend test drives `call:N`'s failure arm after a publish and checks that the record is null after the
  catch, and that a normal return leaves `restore()` unchanged.
- Select-refusal tests for `super`, a pattern parameter, and `arguments[0]` in a member.

**Code-quality acceptance**

- `prepared-class-refusals.ts`: −99 code lines, at most +15 for the three member refusals.
- `from-ast.ts` is unchanged.
- No new module.
- One new IR instruction, with no mode.
- `liftTrampoline` gains one branch, not a second trampoline.
- `hasSimpleParameterList` has two users and no copy.
- No budget grant.

**Correctness acceptance**

- No pass → not-pass on `cls-all` and `class-other`, and at least the unlock's 7 new passes plus `class-ctor.js`.
- No build-time first error in a class member or class value on either list.
- gc byte-identical.
- `check:prepared-bytes` differs only in programs with a class value.
- Acorn M1 and M2 unchanged.
- `check:edition-ratchet` clean.

### Step B (PR 2): `new.target` as a value

**The ABI change, derived in one place.**

- `newTargetParameter(declaration)` (in `this-binding.ts`): `dynamic` if the declaration is an observer without
  `__self` (a top-level function declaration, or a class constructor unit), else none.
- Its two consumers:
  - `sourceCallSignature` (`program-source-direct-calls.ts:29`), which prepends the parameter and so serves every
    direct-call plan;
  - the unit's own parameter list (`prepareSourceFunctionSignatures`'s function-declaration contract, and
    `classMemberContract`, `class-values.ts:54`).
- A plan's signature then carries the leading parameter. The one from-ast consumer of a plan (the `direct` arm after
  `from-ast.ts:7815`) prepends `undefined`.

**Callers that must pass `undefined`, one test each:**

| Caller | Where | Test |
|---|---|---|
| Call-graph `uses` | `program-source-direct-calls.ts:83-93` | a reader called by name inside another function declaration sees `undefined` |
| `plan()` | `program-source-direct-calls.ts:95-107` | a reader called from top-level code, from a closure, and from a class member |
| `lowerNestedFuncCall` | `from-ast.ts:8161` | a nested function declaration that reads `new.target`, called by name, sees `undefined`. On the Prepared lane a nested declaration is a closure value (L0c, `isFunctionLocalDeclaration`) and takes through `__self`; the `nestedFunc` arm prepends `undefined` where it applies |
| The trampoline | `liftTrampoline` | `new F()` sees `F`; `F.call(o)` sees `undefined` |

**Adds**

| Module | Function | What | Reuses |
|---|---|---|---|
| `src/shared/new-target-reads.ts` (moved) | `referencesOwnNewTarget` | Moved from `src/codegen/expressions/new-target-value.ts:35`; legacy imports the moved copy (gc bytes unchanged) | The legacy walk |
| `src/ir/source-dynamic-contracts.ts` | `receiverBindings` | `observesNewTarget` also holds for a function with [[Construct]] that reads `new.target` | Step A's flag |
| `src/ir/this-binding.ts` | `bindEntryNewTarget`, `lowerNewTarget`, `newTargetParameter` | The binding, the read (`undefined` without [[Construct]]), the ABI rule | `bindEntryThis`'s scope binding and capture |
| `src/ir/from-ast.ts` | the declaration prologue (2179-2181), the closure prologue (16610-16634), the `MetaProperty` case before line 5393 | **Three** one-line hooks into `this-binding.ts`: bind the parameter; take through `__self`; read | — |
| `src/ir/function-declaration-values.ts` | `liftTrampoline` | An observer declaration takes and passes the value as the leading argument | Step A's take |
| `src/ir/program-source-direct-calls.ts`, `from-ast.ts` direct arm | `sourceCallSignature`, the plan consumer | The leading parameter, and `undefined` at the call | — |

**Deletes:**

- `newTargetRead` and its check in `classRefusal`, and `symbolReads`'s MetaProperty exception if TDZ no longer needs
  it.
- The duplicate walk: one `new.target` walk remains.

**Tests:**

- `new.target/value-via-{call,new,fpcall,fpapply}.js` and `asi.js` as unit probes against node.
- An arrow inherits `new.target`.
- In a method, `new.target` is `undefined`.
- A nested `new` in an argument list does not leak.
- `new.target === C` in a class constructor.
- The four caller rows above.
- **Pending** (`it.todo`, since fields and static blocks are refused today): `new.target` in a field initializer and
  in a static block is `undefined`.

**Code-quality acceptance:**

- `from-ast.ts` grows by at most 3 lines.
- The ABI rule lives in one function with two consumers.
- One `new.target` walk.
- The binding lives beside `bindEntryThis`.
- No budget grant.

**Correctness acceptance:**

- The 5 `value-via-*` / `asi` rows pass.
- No pass → not-pass on the class lists and the 74 `new.target` files.
- gc byte-identical.
- `check:prepared-bytes` differs only in programs with an observer.

### Not here

- The second slot field and a `newTarget` operand on `dyn.construct`: with `Reflect.construct` (behind built-in
  globals as values) and `super()`.
- Derived kinds: `is-constructor` answering base or derived, and no allocation for a derived class. These belong to
  #7488's extends work: 726 rows gated, a static ceiling estimate of 88–104.

### Risks

- **Single-site invariant.** The publish lives only in `dynamicConstruct`. Every future [[Construct]] entry must
  publish through the same `js.closure.publish-construct`, or an observer class throws a false TypeError.
  - Today every other `call:N` site is a [[Call]] (`source-closure-invocation.ts:181`, `ordinary-to-primitive.ts:162`,
    `dynamic-regexp-test.ts:235`, `dynamic-prototype-methods.ts:252`, `function-object-lowering.ts:701`).
  - The known future entries:
    - spread `new C(...xs)`, refused today at `function-object-lowering.ts:411-416`;
    - the realm's own constructs of a source constructor: `Array.from.call(C, …)`, `Array.of`, species constructors,
      Promise subclassing;
    - `Reflect.construct`;
    - `super()`.
  - Each must reuse the publish, with a test that a class callee is constructed and not thrown at.
- **Generators and async functions** must keep "no [[Construct]] ⇒ constant `undefined`". A take must never move
  into a resumed body.
- **The catch-body reset** must stay in the catch body of every dispatcher entry a publish can precede. Today that is
  `call:N` only.
- **Overlap:** `prepared-class-refusals.ts` and `function-declaration-values.ts` are #7841's and #7842's files too.
  #7844 lands first by decision, and those two then rebase on a smaller refusal module.

### Review round 1 (2026-12-06)

A fresh-context plan review found no sequence that breaks the protocol. All findings are taken; none is rebutted.

| Finding | Where it is addressed |
|---|---|
| The record reset belongs in the catch body only, not in `restore()` | Protocol step 5, step A table |
| The publish and the reservation are gated by one flag | `observesNewTarget`, protocol step 1 |
| Rows admitted at select that fail at build | The phase table, three new select refusals |
| Step B's three hooks, the ABI derived once, every caller that passes `undefined` | Step B |
| `dyn.new_target` is a pure read | Protocol steps 3-4 |
| Field initializers and static blocks | Protocol step 6, a pending test |
| Nits: the symbol filter, `staticValue`, `ClosureInvocationState`, `isFunctionConstructor`, one deletion figure, line numbers | Fixed in place |
| The single-site invariant | Risks |

## Step A delivered (2026-12-06)

Commits `3cacd42890` (step A) and `fec5fa5144` (a direct-eval member refusal the measurement asked for), on the merge
of upstream main `e4855be1e5` (`e9a8c9ffd3`, the base of every measurement below).

### As built

| Concern | Where |
|---|---|
| Gate | `observesNewTarget`: `receiverBindings`' walk (`source-dynamic-contracts.ts:721`, any class definition), into the legalization program (`:583`, `dynamic-value-kinds.ts:291`) |
| Publish | `dynamicConstruct`: `js.closure.publish-construct(callee)` right before `call:N`, under the gate (`dynamic-function-operations.ts:141`) |
| Callables | `IR_CLOSURE_PUBLISH_CONSTRUCT` / `IR_CLOSURE_TAKE_NEW_TARGET` in `FIXED_KINDS` (`core/closure-invocation-callables.ts:25-26`), their signatures (`runtime/closure-invocation-callables.ts`), requirement flags `publishConstruct` / `takeNewTarget` (`native-invocation-requirements.ts`) |
| Record and bodies | `__construct_callee` (`eqref`) with `reserveNewTarget` / `fillNewTarget` (`native-invocation.ts:422`, `:700`); `buildPublishConstructBody` / `buildTakeNewTargetBody` (`closure-invocation-bodies.ts:363`, `:371`): `ref.eq` with the entry's own object, reset to null either way |
| Catch-only reset | `forgetConstruct` in the boundary's catch body, before the rethrow, not in `restore()` (`closure-method-body.ts:119`, `:133`) |
| Class [[Call]] | `liftTrampoline` → `throwUnlessConstructed` (`function-declaration-values.ts:400`, `:418`): the take is the trampoline's first instruction; `undefined` throws `js.object.create-type-error`; `liftFunction` hands `fill` its `__self` (`lifted-helper-function.ts:53`) |
| `C()` | A called class gets its home at the symbol filter (`function-declaration-values.ts:157`, `isCallee` `:180`); the call lowers through the value |
| Refusals | #7840's use, `constructor`-key and destructuring rules deleted; `bodyRefusal` (`prepared-class-refusals.ts:234`) refuses a non-simple parameter list, `super`, `arguments` beyond `.length` and a direct `eval`, through one walker (`holds`, `:243`). The module goes from 392 to 306 lines |

**Deviations from the plan, each for a simpler result:**

- **No `dyn.new_target` instruction.** The trampoline calls `js.closure.take-new-target` directly, as
  `nativeClosureCall` calls `js.closure.call:N`. A new instruction kind would have touched about ten tables for one
  call site.
- **The TypeError is `js.object.create-type-error`**, the realm error contract the legalization's own `realmErrorOf`
  throws, typed dynamic so a `catch` reads it. The plan's `lowerRealmIntrinsicRead("TypeError")` path would have made
  every class program hold the Error family.
- **The simple-parameter rule reuses `isSimpleParameterList`** (§15.1.3, `src/shared/is-strict-function.ts:142`). The
  test inside `sourceDynamicClosureSignature` also checks TypeScript annotations, so it is not the same predicate.
- **A fourth member refusal, a direct `eval`.** The first head run showed
  `privatename-not-valid-eval-earlyerr-{2,4}.js` reaching from-ast's "eval statement has no eval provider" in a member
  at build time. A program with a literal eval site is refused earlier, so any direct eval left in a member has no
  provider.
- **The catch-clears test is structural.** It checks the boundary's instruction lists: the clear sits only in the catch
  body, right before the throw. No program can reach the dispatcher's failure arm after a publish
  (`js.object.is-constructor` admits only source closures).
- **Two rows of the planned run-time table are left out.** `C.valueOf()()` meets "Function.prototype's properties", and
  a top-level destructuring meets the binding-pattern producer. A plain function meets the same walls.

### Measurements

Standalone, Prepared path: `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=<list>`.
Base is `e9a8c9ffd3` (a `git archive` tree). Head is `3cacd42890` for the four lists. Every row that holds a direct
`eval(` call (284 listed, 242 run) was re-run at `fec5fa5144`: no status changed against either run.

| List | Rows | Base pass | Head pass | pass → not-pass | Yield |
|---|---|---|---|---|---|
| #7838's sample | 243 | 6 | 6 | 0 | 0 |
| The `new.target` files (74 listed) | 62 | 13 | 13 | 0 | 0 (step B's) |
| The 4,538 class rows | 4,538 | 99 | **102** | 0 | +3 |
| Every other `class` file | 5,185 | 1,554 | **1,559** | 0 | +5, including `built-ins/Function/internals/Call/class-ctor.js` |

- The 8 new passes are the plan's estimate: the unlock's 7, plus `class-ctor.js`.
- The rows #7840 refused with a #7844 detail now stop at:
  - a select refusal: the 64 heritage rows at extends (#7488), 30 at a static method (#7841), and 9 at the new
    member refusals;
  - or the general module-init walls the phase table names: the logical-assignment statement shape, `Symbol`,
    native-map storage, `let` without an initializer, `Object.getPrototypeOf`.
- No class member or class value fails at build.

| Check | Result |
|---|---|
| gc byte-diff, sample corpus (`byte-diff-corpus.mts`, default + wasi) | IDENTICAL: 2,226 identical binaries, 0 differ, 0 crash, 0 order-dependent |
| `check:prepared-bytes` (805 programs) | 0 differ, at `3cacd42890` and again at `fec5fa5144` |
| Acorn M1 (`--self-parse --json`) | base and head both 3,676,230 B, 0 abort bodies, 5,579 abort sites, run completed |
| Acorn M2 (`--form module --json`) | base and head both 2,974,701 B, 0 abort bodies, 4,621 abort sites, run completed |
| `tests/issue-7840-prepared-class-values.test.ts`, `tests/issue-7844-prepared-new-target.test.ts` | 39 / 39, 8 / 8 |
| #7840 round 1's related vitest set (#7833, #7829, `issue-7354-*`, `issue-3518-*`, #7363, #7372, #7446, #7488, #7500, #7499, #7688, #7713, `test262-prepared-entry`): 322 files, run in batches of 25 | 321 files reported, 11,734 tests. Base 11,531 pass / 203 not pass; head 11,539 pass / 195 not pass. 0 pass → not-pass. 8 not-pass → pass, all in `issue-3518-promise-settlement-source-preservation` (timing, as in #7840's run). `issue-3518-program-abi-seam.test.ts` runs out of its fork's heap on base and on head, so it has no report |
| Gates | `check-loc-budget` and `check-func-budget` (`LOC_GATE_BASE=e4855be1e5`), `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports`, `check:ir-fallbacks`, `check:import-cycles`, `check:ir-layering`, typecheck, lint and prettier all pass, with no grant |

Next: step B (`new.target` as a value).

### Code review round 1 (step A, 2026-12-06)

A fresh-context review found no correctness blocker. The fixes are commit `a1c0968c30`, on a merge of upstream main
`e327ab4167` (`94cd14a25c`).

| Finding | Verdict |
|---|---|
| 1. `isDirectEval` missed `(eval)(s)` | Fixed. `isDirectEvalCall` (`src/shared/body-references-own-this.ts`, which strips parentheses) is exported and used by the member refusal. Test added. (Folding `hasDynamicScope`'s inline copy onto it was taken back after RV's review, see below.) |
| 2. `throwUnlessConstructed` copied `emitThrowTypeErrorIf`'s shape and inlined the contract string | Fixed. `emitThrowTypeErrorIf` (`src/ir/throw-type-error.ts`) takes what builds the error: the native `__new_TypeError` (the default) or the realm contract by its typed name, `RealmTypeErrorContract` (`program/dynamic-realm-calls.ts`, also part of `RealmErrorContract`) |
| 3. A from-ast refusal inside a class member is a build CE, while in a plain function it is an abort body | Rebutted for #7844. This is not a regression (a constructed class already did it), and the select list does not grow. Follow-up: #7885 (member units fail like function units). The review's other leftovers are #7888 (the shared `eq` heap constant and the extern → `eq` cast) and #7889 (`hasDynamicScope` and a parenthesised `eval`, blocked on the owner's OK) |
| 4. A fifth local `EQ_HEAP = -19` | Fixed in part. `EQ_HEAP_TYPE` is exported next to `I31_HEAP_TYPE` (`prototype-receiver-bodies.ts`) and used by the new site, `carrier-bag-read-bodies.ts` and `mixed-object-access-bodies.ts`. `object-same-value-body.ts`, `primitive-layouts.ts` and `object-key-bodies.ts` are in other lanes' open PRs (#7891, #7821, #7839, #7879), so they keep their local copies. They move to #7888 |
| 5. The message gave `var D = class {}` a double space | Fixed. It now names the class as its `name` property does (`functionInstanceName`). Test added |
| 6. The publish and take bodies had different parameter shapes | Fixed. Both take `state: NewTargetState` |
| 7. `self` should be non-optional where `closure` is set | Rebutted: not cheap. An overload pair conflicts with `liftHelperFunction`, which forwards an optional `closure`. `self!` stays at its one site |
| 8. Stale doc sentence in `declarationsReadAsValues` | Fixed |

Re-measured. Base is upstream main `e327ab4167` (a `git archive` tree); head is `a1c0968c30`.

| Check | Result |
|---|---|
| gc byte-diff, sample corpus | IDENTICAL: 2,226 binaries, 0 differ, 0 crash, 0 order-dependent |
| `check:prepared-bytes` | 0 of 805 programs differ |
| Acorn M1 / M2 | base = head: 3,676,230 B, 0 abort bodies, 5,579 sites / 2,974,701 B, 0 abort bodies, 4,621 sites |
| The class rows that hold a direct `eval` call, parentheses included (286 listed, 244 run) | No status change against step A's head |
| #7840 / #7844 tests | 39 / 39, 10 / 10 |
| Gates (`LOC_GATE_BASE=e327ab4167`): the chained ratchets, lint, typecheck, import-cycles, ir-layering | Pass |

Src semantics changed only in the direct-eval refusal, so the 4,538 class rows were not re-run.

### RV review (step A, 2026-12-06)

[RV](https://github.com/loopdive/js2/pull/7918#issuecomment-7461691010) found no correctness blocker and requested
these changes at `7e496f6461`:

| Finding | Verdict |
|---|---|
| 1. An orphaned "Abbreviated heap type `eq`" comment in `carrier-bag-read-bodies.ts` | Fixed: deleted (it described the constant that moved to `EQ_HEAP_TYPE`) |
| 2. `holds`' doc said "the member's own code" but the walker also enters nested functions, unlike `newTargetRead` | Fixed: the doc states the rule `holds` implements, which is nested functions included. The two walkers answer different questions. `new.target` in a nested function is that function's, so `newTargetRead` stops there. `holds` is deliberately conservative and refuses its forms anywhere in the member's code. So they stay separate |
| 3. `fillNewTarget` recomputed the callee's physical index | Fixed: it takes the invocation state `fillNativeInvocationResources` already built |
| 4. The extern → `eq` cast pair in `asEq` and `identity` | Moved to #7888 (project-lead decision) |
| 5. `hasDynamicScope` widened to `(eval)(s)` in shared code, which gc reaches | Taken back: `binding-writes.ts` is unchanged from main, so this PR cannot change JS-environment output. The widening is right per §13.3.6.1. It moves to #7889, blocked on the owner's OK. Before reverting, it was measured on gc (default and wasi) with all 59 test262 files that contain `(eval)` plus 4 synthetic parenthesised direct-eval programs, base `94cd14a25c` vs head: 126 compiles, byte-identical |

## Step B delivered (2026-12-06)

Commit `5b7079ceae`, then two merges, recorded as `29e0997297`: step A's final head (`af5c98e291`), and upstream main
`df158185fa`, which holds step A (#7918).

### As built

| Concern | Where |
|---|---|
| Who observes `new.target` | `src/shared/new-target-reads.ts` (new). `referencesOwnNewTarget` moved from the legacy `new-target-value.ts`, which now imports it, and it replaces `early-errors.ts`'s copy of the meta-property test. `isFunctionConstructor` moved from `function-object-lowering.ts`. `isNewTargetObserver`: has [[Construct]] and reads `new.target` |
| The ABI rule, defined once | `newTargetParameter` (`this-binding.ts:55`): true for an observer without a `__self`, i.e. a top-level declaration or a class constructor. `newTargetContract` (`:60`) is its one projection onto `IrDirectCallSignature.leadingNewTarget`. It is read by `sourceCallSignature` (`program-source-direct-calls.ts:50-51`) and by `classMemberContract` (`class-values.ts`) |
| The unit's leading parameter | `leadingNewTarget` (`this-binding.ts:68`) builds the scope a unit's lowering starts with (`from-ast.ts:1998`), so the parameter comes first |
| A closure's take | `enterClosure` (`this-binding.ts:81`) binds `this` at entry and, for an observer closure, takes [[Construct]]'s record through `takeNewTarget` (`:107`) of its own `__self` (`from-ast.ts:16546`) |
| The trampoline | `liftTrampoline` (`function-declaration-values.ts:409`): a class or an observer declaration takes the record first. A class throws if there is none; a unit that leads with `new.target` receives the take |
| Direct calls | `callArgs` (`this-binding.ts`; `leadDirect` before the review) puts `undefined` before the arguments (`from-ast.ts:7894`). It covers every plan, the call graph's and `plan()`'s, since both carry the signature |
| The read | `environmentRead` (`this-binding.ts`; called in `lowerExprUnchecked`) handles both `this` and `new.target`, and answers `undefined` for any other expression. `new.target` reads its binding, or is `undefined` where its activation has no [[Construct]]; a constructor's read without its binding is refused (RV finding 4). Off the Prepared lane it is not claimed (review finding 6) |
| Gate | `observesNewTarget` also holds for an observer function (`source-dynamic-contracts.ts:723`) |
| Presentation | A unit that leads with `new.target` presents no primitive slot (`ir-program-presentation.ts:386`) |
| Deleted | `newTargetRead` and its select refusal (`prepared-class-refusals.ts`) |

`from-ast.ts` does not grow: every hook replaces a line, through named imports from `this-binding.ts`. No budget grant is
used.

**Deviations from the plan**
- **`lowerNestedFuncCall` needs no change.** On this lane a nested declaration is a closure value, so it takes through
  its own `__self`. The test "a nested declaration called by name and under `new`" covers it.
- **Arrows do not capture `new.target` yet.**
  - On this path an arrow inside a function first stops at "closure must have a return type annotation", so a capture
    would have no caller and no test.
  - After review finding 3 there is no arrow branch: a test pins the arrow wall and fails once arrows lower.
  - Fields and static blocks stay an `it.todo`.

### Measurements

Base: upstream main `df158185fa` (a `git archive` tree, which holds step A). Head: `29e0997297`.

| Check | Base | Head |
|---|---|---|
| The `new.target` files (62 of 74 run) | 13 pass | **19 pass**: `new.target/value-via-{call,new,fpcall,fpapply,member}.js` and `asi.js`. 0 pass → not-pass |
| The 4,538 class rows | 102 pass | 102 pass, no status change |
| The 5,185 other `class` files | 1,559 pass | 1,559 pass, no status change |
| gc byte-diff, sample corpus | — | IDENTICAL, 2,226 binaries |
| `check:prepared-bytes` | — | 0 of 805 programs differ |
| Acorn M1 | 3,676,230 B, 0 abort bodies, 5,579 abort sites | identical |
| Acorn M2 | 2,974,701 B, 0 abort bodies, 4,621 abort sites | identical |
| `tests/issue-7840-prepared-class-values.test.ts`, `tests/issue-7844-prepared-new-target.test.ts` | — | 54 passed, 2 todo |
| Gates (`LOC_GATE_BASE=df158185fa`): the chained ratchets, `check:ir-fallbacks`, import-cycles, ir-layering, typecheck, lint, prettier | — | pass, no grant |

### Step B review (2026-12-06)

Adversarial review of `29e0997297`: REQUEST_CHANGES, 9 findings. Fixed in `b17a826985`, on a merge of upstream main
`3208f6d927` (`3b47ce1d65`).

| # | Finding | Verdict |
|---|---|---|
| 1 | The leading `new.target` parameter changed the gc/wasi Prepared contract too | **Fixed.** `newTargetParameter(fn, lane)` is true only on the Prepared dynamic lane. The unit contract (`sourceCallSignature`, `classMemberContract`), the lowering (`leadingNewTarget`) and the presentation (`createsFunctionObjects`) read the same predicate, so gc and wasi keep their old shape. Test: a typed caller compiles on both |
| 2 | An exported observer with a primitive signature lost its export slot silently | **Fixed.** Refused by name: "an exported function that reads new.target has no slot for it in its export's signature (#7844)". Test added |
| 3 | The arrow demote branch in `lowerEnvironmentRead` had no caller and no test | **Fixed.** Branch removed. The arrow wall ("closure must have a return type annotation") is pinned by a test that fails once arrows lower |
| 4 | Two lane predicates of different shape | **Fixed.** Every hook uses `onPreparedDynamicLane(resolver)`; the presentation uses its policy twin `createsFunctionObjects` |
| 5 | `new.target`'s `target` identifier counted as a value read of the declaration, so a typed observer lost its direct call | **Fixed.** Shared `isMetaPropertyName`, used by `readsValue` and the class refusals. Test: a typed observer called by name stays a direct call |
| 6 | `isEnvironmentRead` claimed `new.target` off the lane, copying the generic fallthrough's message | **Fixed.** Claimed on the lane only; the generic fallthrough keeps the rest |
| 7 | Stale docs (`bindNewTargetParameter`, the `__self`-first comment) | **Fixed** |
| 8 | Naming and shape: rename `this-binding.ts`; `environment` namespace; `leadDirect` copies; `SourceCallableUnit` loose fields | Namespace import replaced by named imports (RV finding 2), `callArgs` takes the builder and does not copy, `SourceCallableUnit` carries its `contract`. **Rename rebutted**: `this-binding.ts` is named in generated bundles and `compiler-boundaries.json`; the rename is churn with no behaviour, left for a cleanup that regenerates them |
| 9 | `referencesOwnNewTarget` re-walks the body on each query | **Rebutted (after RV finding 3).** The `WeakMap` cache is gone: it was unmeasured, module-level state shared with the legacy codegen. The walk is short and stops at nested functions; Acorn M1/M2 compile time does not move (below). Passing the answer down would thread it through three pipelines (contract, lowering, presentation) for no measured gain |

**Re-measured after the fixes.** Base: upstream main `3208f6d927` (a `git archive` tree). Head: `b17a826985`.
Outputs are in the session scratchpad, not in `benchmarks/results`.

| Check | Base | Head |
|---|---|---|
| The `new.target` files (62 run) | 13 pass | **19 pass**, the same 6 rows as before the review. 0 pass → not-pass |
| The 4,538 class rows | 102 pass | 102 pass, no status change |
| The 5,185 other `class` files | 1,559 pass | 1,559 pass, no status change |
| gc byte-diff, sample corpus | — | IDENTICAL, 2,226 binaries |
| Prepared front door on gc and wasi: 4 `new.target` probes, the `new.target` list and a class sample (321 sources per target) | — | 642 of 642 rows identical (binary hash and errors) |
| `check:prepared-bytes` | — | 0 of 805 programs differ |
| Acorn M1 | 3,676,230 B, 0 abort bodies, 5,579 abort sites | identical |
| Acorn M2 | 2,974,701 B, 0 abort bodies, 4,621 abort sites | identical |
| `tests/issue-7840-prepared-class-values.test.ts`, `tests/issue-7844-prepared-new-target.test.ts` | — | 37 passed; 22 passed, 1 todo |
| Gates (`LOC_GATE_BASE=3208f6d927`, current upstream main): loc, func, coercion-sites, oracle-ratchet, dead-exports | — | pass, no grant |

### RV review (#7929, 2026-12-06)

Fresh-context review of `5b67bd7dba`: REQUEST_CHANGES, no correctness blocker. Fixed in `c469e329b6`, then upstream
main `c25effc634` merged (`3f3971e51a`).

| # | Finding | Verdict |
|---|---|---|
| 1 | `from-ast.ts` doc: "global fnEnv", a rename artifact | **Fixed.** "global environment" restored |
| 2 | The lone `import * as fnEnv` in `from-ast.ts` | **Fixed.** Named imports, like the module's other importers (the type in its own `import type` line, as for `function-declaration-values.ts`). The read is one `environmentRead`, which answers `undefined` for any other expression, so the import fits one line and `from-ast.ts` does not grow. No rename, so no bundle or boundaries churn |
| 3 | The module-level `WeakMap` in `new-target-reads.ts`, unmeasured and shared with legacy | **Fixed.** Dropped. Step B review row 9 now records it as rebutted: Acorn M1/M2 compile time does not move without it |
| 4 | `new.target` answered `undefined` silently without a binding; a cast after the kind check | **Fixed.** `undefined` only where the activation (the nearest function, field or static block, not an arrow: `newTargetOwner`) has no [[Construct]]; otherwise `demoteToLegacy`. The scope is typed `ScopeBinding`, so the narrowing replaces both casts (`new.target` and `this`) |
| Nit | `liftClosureBody` opened a source-map scope even when the closure binds nothing | **Fixed.** `enterClosure` takes the site (`at`) and calls it only when it binds `this` or takes `new.target` |

**Is the refusal (finding 4) reachable?** No, today. The branch is instrumented and run on every test262 file
that names `new.target` (118 files, 99 run), plus 13 probes. The probes cover an arrow in a constructor function or a
class constructor, `eval("new.target")`, a method, a field, a static block, a getter, a generator, a nested
declaration and an Annex B function. Neither the files nor the probes reach it. An arrow inside a constructor stops at
"closure must have a return type annotation" or lowers to an abort body before its read. It is an invariant guard for
when arrows lower, not a claim-then-withdraw. The arrow-wall test pins the moment it becomes reachable: arrow capture
must then bind `new.target` at select, not here.

**RV approval (2026-12-07).** RV approved `64622cda16` with one swap: the unreachable `demoteToLegacy` in `environmentRead` is now `throw new IrInvariantError("selection-preparation-mismatch", "build", …)`, like from-ast's other build invariants.

**Measured.** Base: upstream main `c25effc634` (a `git archive` tree in the scratchpad). Head: `3f3971e51a`.

| Check | Result |
|---|---|
| Gates (`LOC_GATE_BASE=c25effc634`): loc, func, coercion-sites, oracle-ratchet, dead-exports | pass, no grant |
| typecheck, lint, `check-compiler-boundaries --mode inventory --base c25effc634` | pass (`inventoryValid: true`) |
| `tests/issue-7840-prepared-class-values.test.ts`, `tests/issue-7844-prepared-new-target.test.ts` | 59 passed, 1 todo |
| gc byte-diff, sample corpus | IDENTICAL, 2,226 binaries |
| `check:prepared-bytes` | 0 of 805 programs differ |
| Acorn M1 | 3,676,230 B, 0 abort bodies, 5,579 abort sites, on base and head |
| Acorn M2 | 2,974,701 B, 0 abort bodies, 4,621 abort sites, on base and head |
| The 62 `new.target` files (instrumented run) | the same status per file as step B's head: 19 pass |

**Arrow capture (2026-12-08, merge of main `c19e34da5a`).** Main now lowers untyped arrows on the Prepared path
(#7945), so the arrow-wall test failed as it was written to: `var F = function () { var a = () => new.target; … }`
reached `environmentRead`'s build invariant. An arrow that reads `new.target` now captures its function's `new.target`
scope binding, exactly as it captures `this` (`analyseClosureCaptures`, `NEW_TARGET` exported from `this-binding.ts`).
Where the function binds none (off the lane, or no [[Construct]]), there is nothing to capture and the read stays
`undefined` or the legacy fallthrough. The wall test is replaced by node-agreement rows for an arrow inside a function
expression, a declaration (two arrows deep), a class constructor and a nested function. `check:prepared-bytes`:
0 of 805 programs differ against the merge commit without this change.
