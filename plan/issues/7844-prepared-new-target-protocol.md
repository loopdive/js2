---
id: 7844
title: "Prepared whole-program path: the new.target protocol (class [[Call]] throws, new.target as a value)"
status: in-progress
created: 2026-12-06
updated: 2026-12-06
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
  - Reservation is gated on uses (`native-invocation-requirements.ts:375-385`).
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
   - It is reserved only when some unit uses `js.closure.publish-construct` or `js.closure.take-new-target`
     (requirement flags beside `publishArgc` / `argumentsLength`).
   - **Room for later:** `Reflect.construct` and `super()` add a second global, `__construct_new_target` (externref),
     published together with the callee. The match stays on the callee (the entry being entered); the value returned
     on a match becomes the second field. Until then the value on a match is the callee itself, because `new C()` has
     NewTarget = C (§13.3.5.1.1 step 7).
2. **Publish.**
   - `dynamicConstruct`'s `construct` arm (`dynamic-function-operations.ts:124-152`) calls
     `js.closure.publish-construct(callee)` as the last instruction before `call:N` (lines 136-142).
   - That is after `prototype` is read and the object is made, and after every argument was evaluated (by from-ast,
     before `dyn.construct`). So a nested `new` cannot overwrite the record.
   - Only that arm publishes. The not-a-constructor, built-in and bound arms throw or abort first.
3. **Take.**
   - `dyn.new_target(self)` is legalized to `js.closure.take-new-target(self)`. It reads the record, compares it with
     `self` (`ref.eq`), resets the record to null and answers: on a match, the callee as a dynamic value; otherwise
     `undefined`.
   - It is emitted only at the entry of an **observer**: a callable that has [[Construct]] (`constructorKindOf(fn) !==
     none`, `function-object-lowering.ts:153`) and needs `new.target`. Step A: every class trampoline. Step B: also a
     function that reads `new.target`, itself or through an arrow.
   - A non-observer never reads the record. A record it leaves behind matches no one else, and the next publish
     replaces it.
4. **Class [[Call]].**
   - The class trampoline's take is its **first instruction**: before any argument is used, and before anything that
     can throw.
   - On `undefined` it throws `TypeError: Class constructor C cannot be invoked without 'new'`, through the `throwing` /
     `typeErrorThen` helper `dynamicConstruct` already uses (`dynamic-function-operations.ts:50`).
   - The check is in the trampoline because an implicit constructor has no unit (`sourceCallableUnit`,
     `function-declaration-values.ts:255`), and because §10.2.1 step 2 throws before any parameter default runs.
5. **The one remaining case: the same callee, a throw after publish and before its entry.**
   - **The window.** It runs from the publish to the trampoline's first instruction, inside `call:N`
     (`buildNativeClosureMethodDefinition`, `closure-method-body.ts:152-232`).
   - **Before the `try_table`**, the dispatcher only copies three globals into locals (`closure-method-body.ts:102-107`).
     That cannot throw.
   - **Inside it**, everything that can throw before the callee runs unwinds through the boundary's catch
     (`buildClosureInvocationBoundary`, `closure-method-body.ts:108-118`): the failure arm's TypeError (lines 56-77) and
     an argument conversion (`closure-argument-bodies.ts`, e.g. `toBigInt`).
   - **That catch is the single point.** In a program that publishes, its `restore` (lines 95-102) also resets the
     record to null. It runs only on the exception path, so normal calls still pay nothing. A trap (stack exhaustion) is
     not caught by the module's tag and ends the program.
   - **Hence a later plain `C()` cannot see a stale `C`:**
     - on success, C's first instruction took and cleared the record;
     - on a throw before it, the boundary's catch cleared the record;
     - in any other state the record names a different callee (or nothing) and does not match.
   - The failure arm is also unreachable for a published callee: `js.object.is-constructor`
     (`dynamic-function-operations.ts:156`) admits only source closures, and each has an arm. The catch reset does not
     rely on that.
6. **Read (step B).**
   - `new.target` is a scope binding the entry sets beside `this` (`bindEntryThis`, `src/ir/this-binding.ts:25`):
     §9.1.1.3 keeps [[ThisValue]] and [[NewTarget]] side by side.
   - Arrows reach it through the scope, captured like any binding.
   - In a method, accessor, generator or async function it is `undefined`: they have no [[Construct]].
   - A function declaration's unit receives the trampoline's take as a leading parameter, and a planned direct call
     passes `undefined`. The take needs `__self`, which only the closure entry has.

## Implementation Plan

### Step A (PR 1): the slot and class [[Call]]

**Adds**

| Module | Function | What | Reuses |
|---|---|---|---|
| `src/ir/core/closure-invocation-callables.ts` | `FIXED_KINDS` | `IR_CLOSURE_PUBLISH_CONSTRUCT`, `IR_CLOSURE_TAKE_NEW_TARGET` | The fixed-kind table; no new family |
| `src/ir/program/native-invocation-requirements.ts` | requirement builder (lines 375-385) | `publishConstruct`, `takeNewTarget` from `uses` | The `publishArgc` / `argumentsLength` derivation |
| `src/runtime/wasmgc/values/closure-invocation-bodies.ts` | `buildPublishConstructBody`, `buildTakeNewTargetBody` | `any.convert_extern`, `ref.cast eq`, `global.set`; `global.get`, `ref.eq`, reset, select | Beside the argc pair, with the same state record (`ClosureArgumentState`) |
| `src/runtime/wasmgc/values/closure-method-body.ts` | `buildClosureInvocationBoundary` (line 83) | `restore` resets the record when the state carries it | The existing catch path |
| `src/backend/wasmgc/resources/native-invocation.ts` | `reserveNativeInvocationResources` (line 226), the fill | The global and the two functions under the requirement | `receiver` / `publishArgc` gating |
| `src/ir/core/nodes.ts`, `builder.ts`, `runtime/verify.ts`, `lower-generic.ts` | the `dyn.*` tables | `dyn.new_target { self, classCall?: string }` | The `dyn.arguments_length` row in each table |
| `src/ir/program/dynamic-function-operations.ts` | `dynamicConstruct` (line 111); new `dynamicNewTarget` | The publish before the call; the take, and for `classCall` the `throwing` arm | `closureCall`, `throwing` (line 50) |
| `src/ir/lifted-helper-function.ts` | `liftFunction` (line 39) | `fill` also receives the `__self` value that line 50 already adds | No new lifting helper |
| `src/ir/function-declaration-values.ts` | `liftTrampoline` (line 391) | A class (`ts.isClassLike(value.declaration)`, as at line 255) takes first | The one trampoline |
| `src/ir/function-declaration-values.ts` | `readsValue` (line 168) | A class callee counts as a value read, so `C()` lowers through its home (`lowerBindingCall`), not as a planned direct call (the unlock's `class-ctor.js` fail) | `lowerBindingCall` |

**Deletes** (`src/ir/prepared-class-refusals.ts`): `valueUse`, `isConstructOrMemberRead`, `CLASS_VALUE_KEYS`,
`programKeyRefusal`, `isConstructorKeyLiteral`, `destructuresConstructor`, `isAdmittedElementKey`, `isComparedOrRead`,
the `isStrictEqualityOperator` import, and the use check at the end of `classRefusal`. Together that is about 140
lines of select-time guessing about run-time reachability. The `export default C` mapping to
`class-export-unsupported` stays (#7842).

**Keeps:** `newTargetRead` (step B removes it), and the multiple-source refusal (#7842).

**Tests** (`tests/issue-7840-prepared-class-values.test.ts`, plus a new `tests/issue-7844-*.test.ts`):

- The three hole tests (lines 213-236) flip to "throws a TypeError".
- The 15-row use-refusal table (lines 96-133) becomes a run-time table checked against node:
  - a call form (`C()`, `C.call`, `C.apply`, `C.bind(…)()`, `C?.()`, a tag, `(0, C)()`, `Reflect.apply` when
    reachable) throws a TypeError;
  - a store, an argument or a comparison answers node's value.
- The implicit constructor throws before an argument's `valueOf` runs.
- **Stale record:** after `new F()` of a non-observer F (which leaves F recorded), `C()` throws and `new C()`
  succeeds. A backend test drives the failure arm of `call:N` after a publish and checks that the record is null in
  the catch.

**Code-quality acceptance:**

- `prepared-class-refusals.ts` shrinks by at least 120 lines.
- `from-ast.ts` is unchanged.
- No new module: the callables sit in `FIXED_KINDS` and the argc pair's module.
- One new IR instruction.
- `liftTrampoline` gains one branch, not a second trampoline.
- No budget grant.

**Correctness acceptance:**

- No pass → not-pass on `cls-all` and `class-other`, and at least the unlock's 7 new passes plus `class-ctor.js`.
- gc byte-identical.
- `check:prepared-bytes` differs only in programs with a class value.
- Acorn M1 and M2 unchanged.
- `check:edition-ratchet` clean.

### Step B (PR 2): `new.target` as a value

**Adds**

| Module | Function | What | Reuses |
|---|---|---|---|
| `src/shared/new-target-reads.ts` (moved) | `referencesOwnNewTarget` | Moved from `src/codegen/expressions/new-target-value.ts:35`, so the IR does not import codegen | The legacy walk; legacy imports the moved copy (gc bytes unchanged) |
| `src/ir/source-dynamic-contracts.ts` | `receiverBindings` (line 703) | `observesNewTarget`: some function that has [[Construct]] reads `new.target`, itself or through an arrow | The single function-like walk, beside `closuresReadArgumentsEntry` |
| `src/ir/this-binding.ts` | `bindEntryNewTarget`, `lowerNewTarget` | The entry binding and the read; `undefined` for a function without [[Construct]] | `bindEntryThis`'s scope binding and capture |
| `src/ir/from-ast.ts` | the closure prologue (near the `bindEntryThis` / arguments-count lines, ~16610-16634); the `MetaProperty` case before the unsupported-kind fallthrough (line 5393) | Two one-line hooks into `this-binding.ts` | — |
| `src/ir/function-declaration-values.ts` | `liftTrampoline` | An observer declaration takes and passes the value as the unit's leading parameter | The step-A take |
| `src/ir/program-source-direct-calls.ts` | `sourceCallSignature` (line 29) and the direct-call lowering | An observer's unit has the leading parameter; a direct call passes `undefined` | The existing signature builder |
| `src/ir/class-values.ts` | `classMemberContract` (line 54) | An observing constructor gets the leading parameter from the trampoline | The all-dynamic contract |

**Deletes:**

- `newTargetRead` and its check in `classRefusal`, and `symbolReads`'s MetaProperty exception if TDZ no longer needs
  it.
- The duplicate walk: `newTargetRead` and legacy's `referencesOwnNewTarget` are the same "own activation, arrows
  included" search; after the move there is one.

**Tests:**

- `new.target/value-via-{call,new,fpcall,fpapply}.js` and `asi.js` as unit probes against node.
- An arrow inherits `new.target`.
- `new.target` in a method is `undefined`.
- A direct call sees `undefined`.
- A reader called from inside a constructor sees `undefined`.
- A nested `new` in an argument list does not leak its target.
- `new.target === C` inside a class constructor.

**Code-quality acceptance:**

- `from-ast.ts` grows by at most 2 lines.
- One `new.target` walk in the codebase.
- The entry binding lives beside `bindEntryThis`, with no second entry-binding module.
- No budget grant.

**Correctness acceptance:**

- The 5 `value-via-*` / `asi` rows pass.
- No pass → not-pass on the class lists and on the 74 `new.target` files.
- gc byte-identical.
- `check:prepared-bytes` differs only in programs with an observer.

### Not here

- The second slot field and a `newTarget` operand on `dyn.construct`: with `Reflect.construct` (behind built-in
  globals as values) and `super()`.
- Derived kinds: `is-constructor` answering base or derived, and no allocation for a derived class. These belong to
  #7488's extends work: 726 rows gated, a static ceiling estimate of 88–104.

### Risks

- **Generators and async** must keep "no [[Construct]] ⇒ constant `undefined`". A take must never move into a resumed
  body.
- **The boundary reset** must stay on the catch path of every dispatcher entry a publish can precede. Today that is
  `call:N` only; `apply-vector` shares the boundary anyway (`closure-vector-apply-body.ts:169`).
- **Overlap:** `prepared-class-refusals.ts` and `function-declaration-values.ts` are #7841's and #7842's files too.
  #7844 lands first by decision, and those two then rebase on a smaller refusal module.
