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

## Design

### Candidates

| | (1) Extra closure-call ABI parameter | (2) A separate [[Construct]] entry per callable | (3) A per-call realm slot (chosen) |
|---|---|---|---|
| Shape | Every lifted closure and the dispatcher take `newTarget` | A second funcref (struct field or bag) and a `js.closure.construct:N` dispatch over it | A global `__new_target`: `new` publishes it, the callee's entry takes it |
| Cost to ordinary calls | One extra operand at every call site and in every closure signature | None | **None**: no [[Call]] route writes the slot |
| gc output | Untouched (Prepared-only) | Untouched | Untouched |
| `check:prepared-bytes` | Every program with a closure changes: every closure type changes, and the dispatcher matches arms by `funcTypeIdx` (`closure-method-body.ts:125-145`) | Every program that has a function object changes: a second trampoline per constructor and a second dispatch chain per arity | Only programs that hold a class value or read `new.target` change (the requirement gate) |
| Generators and async | Fine | Fine | Fine. They have no [[Construct]], so their own `new.target` is `undefined`; a take belongs to the call, not the first resume |
| `Reflect.construct`, `newTarget !== F` | Natural | Natural | Natural: publish the operand instead of the callee |
| Derived classes, `super()` | Natural | Natural | Natural: `super(…)` is a construct of the parent that publishes the derived constructor's own `new.target` |
| Arrows | Capture the entry value | Same | Same: an entry binding that arrows capture, like `this` |
| Class [[Call]] throws | The trampoline tests the parameter | Statically: the [[Call]] entry is a throw | The class trampoline takes the slot and throws on `undefined` |
| Blast radius | Core IR (`IrClosureSignature`), every call lowering, every dispatcher | Closure layout, `init-function`, dispatcher, trampolines | The dispatcher's protocol module and two IR instructions; the same shape as `__argc` (#7562) |

**Chosen: (3), the realm slot, as a publish/take protocol.** Reasons:

- **The pattern already exists.** The dispatcher carries the call's out-of-band state in realm globals: `__current_this`,
  `__argc`, `__extra_args` (`src/backend/wasmgc/resources/native-invocation.ts:266-276`). The argument count already
  works this way:
  - a caller publishes it (`buildPublishArgcBody`, `src/runtime/wasmgc/values/closure-invocation-bodies.ts:345`);
  - the callee takes it at entry and clears it (`buildArgumentsCountBody`, line 304);
  - its reservation is gated on the program's uses (`native-invocation-requirements.ts:375-385`).

  `new.target` is the same shape with one value. It reuses that machinery, so no second mechanism is added.
- **It is the only candidate that costs nothing on [[Call]].**
  - Only [[Construct]] publishes.
  - Only a function that has [[Construct]] (`constructorKindOf(fn) !== none`, `function-object-lowering.ts:153`) takes,
    and the take resets the slot to `undefined`.
  - So the slot is `undefined` everywhere except between a publication and the next take. Only the dispatcher's own
    arm match runs in between: no user code. Every [[Call]] route therefore finds `undefined` without being changed:
    `call:N`, `apply-vector`, the built-in caller, bound functions, the realm's accessor calls and planned direct calls.
- **It does not mirror legacy.** Legacy stores an i32 class id in `__new_target_classid` (`src/codegen/new-target.ts:65`)
  and maps it back to a class object by dispatch (`src/codegen/expressions/new-target-value.ts`). The IR stores the
  constructor value itself, so `newTarget !== F` (Reflect.construct, `super()`) is not a special case. Legacy's arrow
  snapshot (`NEW_TARGET_LEXICAL_LOCAL`) is matched by an ordinary captured entry binding.

### The protocol

1. **Slot.**
   - `__new_target`, an externref global of the native invocation owner, reserved next to `__argc`.
   - Reserved only when some unit uses `js.closure.publish-new-target` or `js.closure.take-new-target` (requirement
     flags `publishNewTarget` and `takeNewTarget`, beside `publishArgc` and `argumentsLength`).
   - A program without a class value or a `new.target` read emits nothing new.
2. **Publish** (`[[Construct]]`).
   - `dynamicConstruct`'s `construct` arm calls `js.closure.publish-new-target(callee)` as the last instruction before
     the `call:N`: after `prototype` is read and the object is made, so a nested `new` cannot overwrite it.
   - Only that arm publishes. The not-a-constructor, built-in and bound-function arms throw or abort first.
   - The operand is the callee. A separate `newTarget` operand on `dyn.construct` comes with its first user
     (`Reflect.construct`, `super()`), not before.
3. **Take** (entry). `dyn.new_target`, legalized to `js.closure.take-new-target()`, reads the slot and resets it to
   `undefined`. It is emitted once, at the entry of each callable that has [[Construct]], in a program that publishes:
   - a **function declaration's unit** and a **function expression's lifted body**: in from-ast's prologue, next to
     the `arguments` count (`from-ast.ts:2179`, `:16634`);
   - a **class trampoline** (`liftTrampoline`, `function-declaration-values.ts:391`), the class's only entry.
   - A function that has no [[Construct]] (method, accessor, arrow, generator, async) never receives a publication.
     Its own `new.target` is the constant `undefined`, with no take.
4. **Class [[Call]].**
   - The class trampoline's take carries the class's name. The legalization throws
     `TypeError: Class constructor C cannot be invoked without 'new'` on `undefined`, through the `throwing` /
     `typeErrorThen` helper `dynamicConstruct` already uses (`dynamic-function-operations.ts:50`).
   - The check is in the trampoline, not the constructor unit, because an implicit constructor has no unit
     (`sourceCallableUnit`, line 255). Also, §10.2.1 step 2 throws before any parameter default runs.
   - The trampoline passes the value to the constructor unit as a leading parameter, but only when that unit reads
     `new.target` (`classMemberContract`, `class-values.ts:54`). Only the trampoline calls a member unit (#7840:
     members are never direct-call targets), so no other caller has to supply it.
5. **Read.**
   - `new.target` in a function is a scope binding the entry sets, beside `this` (`bindEntryThis`,
     `src/ir/this-binding.ts:25`): §9.1.1.3 keeps [[ThisValue]] and [[NewTarget]] side by side in the function
     Environment Record.
   - Arrows reach it through the scope, which captures it like any binding.
   - In a method, accessor, generator or async function it is `undefined`.
   - At script top level it is an early error, already passing.

### What this leaves open

- **Derived classes** reuse this unchanged. `new D()` of a derived kind does not allocate (`is-constructor` then
  answers the kind, not a bit). `super(…)` is a `dyn.construct` of D's [[GetPrototypeOf]] that publishes D's own
  `new.target` and binds `this` from its result.
- **`Reflect.construct(F, args, NT)`** is the same instruction with the explicit operand: `prototype` is read from
  `NT`, and `NT` is published.

## Implementation Plan

### Modules (one concern each)

| Concern | Module | Change |
|---|---|---|
| Callables | `src/ir/core/closure-invocation-callables.ts` | `IR_CLOSURE_PUBLISH_NEW_TARGET`, `IR_CLOSURE_TAKE_NEW_TARGET` in `FIXED_KINDS`, beside `publish-argc` / `arguments-length` |
| Requirements | `src/ir/program/native-invocation-requirements.ts` | Two flags from `uses`, as `publishArgc` / `argumentsLength` (lines 382-383) |
| Runtime bodies | `src/runtime/wasmgc/values/closure-invocation-bodies.ts` | `buildPublishNewTargetBody`, `buildTakeNewTargetBody` (`global.get`; `global.get $undefined`, `global.set`), beside the argc pair |
| Reservations | `src/backend/wasmgc/resources/native-invocation.ts` | The global and the two functions, under the same requirement gating as `receiver` / `publishArgc` (lines 252-300) |
| IR instruction | `src/ir/core/nodes.ts`, `builder.ts`, `runtime/verify.ts`, `lower-generic.ts` | `dyn.new_target { classCall?: string }`: one new `dyn.*` arm in each table, shaped like `dyn.arguments_length` (no operand, dynamic result) |
| Legalization | `src/ir/program/dynamic-function-operations.ts` | `dynamicConstruct`: the publish before the call. `dynamicNewTarget`: the take, and for a class the `throwing` arm. No new helper. |
| Entry binding | `src/ir/this-binding.ts` (rename to `function-environment.ts` if the reviewer prefers, as it then holds both fields) | `bindEntryNewTarget` and `lowerNewTarget`. from-ast gets two one-line hooks: the prologue, and the `MetaProperty` case of `lowerExprUnchecked`. |
| Trampoline | `src/ir/function-declaration-values.ts` | `liftTrampoline`: a class takes first and passes the value on. `SourceCallableUnit` gains no field: the class test is `ts.isClassLike(declaration)`, already used at line 255. |
| Contract | `src/ir/class-values.ts` | `classMemberContract`: a constructor that reads `new.target` gets the leading parameter |
| Program fact | `src/ir/source-dynamic-contracts.ts` | `receiverBindings` (line 703), the one walk over function-likes: `constructorsTakeNewTarget` (a class value, or a `new.target` read in or under a function that has [[Construct]]), beside `closuresReadArgumentsEntry` |
| Class callee | `src/ir/function-declaration-values.ts` | `readsValue` (line 168): a class callee is a value read, since a class has no direct call. `C()` then lowers through its home (`lowerBindingCall`), not as a planned direct call (the unlock's `class-ctor.js` fail). |
| Refusals | `src/ir/prepared-class-refusals.ts` | Deletions (below) |

**Reuses:**

- the dispatcher's realm-global protocol and its requirement gating;
- `throwing` / `typeErrorThen`;
- `constructorKindOf` / `isFunctionConstructor` as the one "has [[Construct]]" predicate;
- the scope binding and capture that `this` uses;
- `receiverBindings`'s single walk;
- `lowerBindingCall` for a class callee.

**Duplicates removed:**

- `newTargetRead`, `programKeyRefusal`, `isConstructorKeyLiteral`, `destructuresConstructor`, `isAdmittedElementKey`,
  `isComparedOrRead`, `valueUse` and `CLASS_VALUE_KEYS`: about 150 lines of select-time reasoning that guessed at
  run-time reachability.
- `isConstructOrMemberRead` and the `CLASS_VALUE_KEYS` allow-list go too.
- `symbolReads`'s MetaProperty exception stays only if TDZ (#7842) still needs it.

### Refusals and tests

| #7840 refusal | After #7844 | Why |
|---|---|---|
| A class use: bare call, `C?.()`, tagged template, `(0, C)()`, `call` / `apply` / `bind`, argument, store, return, comparison, `typeof`, `delete`, other key, `Reflect.apply` | **Deleted** | Every route into the class reaches its trampoline, which throws |
| `constructor` key read, `"constructor"` string, `constructor` destructuring | **Deleted** | Same |
| A member reads `new.target` | **Deleted** | Constructor: the parameter. Method: `undefined`. Arrow: the captured binding. |
| Hole tests (`issue-7840-prepared-class-values.test.ts:213-236`) | **Flip** to "throws a TypeError" | — |
| The 15-row `it.each` of use refusals (lines 96-133) | **Becomes** run-time tests against node: each throws a TypeError, or answers node's value for a store or a comparison | — |
| `export default C` → `class-export-unsupported` | Stays | #7842 |
| More than one source (eval / `Function` text) | Stays | Open question 2: the stated reason (a text may call the class) is gone; whether an eval text can resolve the class's home is #7842's question |
| TDZ, written binding, nested, computed key, accessor, static, field, private, generator, async | Stay | Their own issues |

### Step split

1. **#7844 step A: the protocol and class [[Call]].**
   - Slot, publish and take, the class trampoline's throw, the class callee as a value call, and the refusal deletions.
   - The hole tests flip; the use refusals become run-time tests.
   - Yield ~8 rows (estimate: the unlock's 7, plus `class-ctor.js`).
2. **#7844 step B: `new.target` as a value.**
   - The entry binding, the from-ast `MetaProperty` arm, arrows, and the class constructor's parameter.
   - Yield ~5 rows (estimate: `new.target/value-via-*`, `asi`).
   - The arrow rows also need closure parameter annotations.

   The split is clean: B adds readers only, A adds the protocol. One PR is acceptable if the reviewer prefers it,
   since B is about 60 lines.
3. **Not here:**
   - the `newTarget` operand on `dyn.construct` (with `Reflect.construct`, behind built-in globals as values);
   - derived kinds and `super()` (#7488's extends refusal: 726 rows gated, ceiling estimate 88–104).

### Acceptance

**Correctness:**

- `cls-all` and `class-other` re-run: no pass → not-pass, and at least the unlock's 7 new passes.
- The 5 `new.target/value-via-*` / `asi` rows pass (step B).
- `check:edition-ratchet` clean on a full standalone IR run.
- gc byte-identical (`scripts/byte-diff-corpus.mts`).
- `check:prepared-bytes`: only programs with a class value or a `new.target` read differ (expected: none of the 805).
- Acorn M1 and M2: unchanged bytes and abort sites.
- Node-checked probes:
  - `C()`, `C.call(o)`, `C.apply(o, [])`, `C.bind(o)()`, `C?.()`, a tagged template, `(0, C)()`;
  - `Reflect.apply(C, …)` once Reflect is a value;
  - the three hole forms;
  - an implicit constructor, which throws before any argument is converted.

  All of them throw a TypeError.
- Further node-checked probes:
  - `new.target === F` under `new`, and `undefined` under a call;
  - an arrow's inherited value;
  - `new.target` in a method is `undefined`;
  - a nested `new` inside an argument list does not leak its target;
  - a call inside a constructor of a function that reads `new.target` sees `undefined`.

**Code quality:**

- No `loc-budget-allow:` / `func-budget-allow:` grant.
- `from-ast.ts` grows by at most the two hook lines.
- `prepared-class-refusals.ts` shrinks by at least 120 lines.
- The two new callables sit in `FIXED_KINDS` and the argc pair's module: no second protocol module.
- No new trampoline.
- `dyn.new_target` is the only new instruction.
- Every adversarial-review finding is fixed or rebutted in the PR body.

### Risks

- **The invariant "undefined outside publish → take" is a hidden contract.**
  - Pin it with tests: a constructor that calls a `new.target` reader by a direct call and through the dispatcher.
  - Pin it in the take body's comment.
  - An exception between publish and take is impossible today: `is-constructor` admits only source closures, whose
    arm matches. Any future arm that can throw before the take must clear the slot in the boundary's catch
    (`buildClosureInvocationBoundary`, `closure-method-body.ts:83`).
- **Generators and async functions:** their foundation must keep the rule that a function with no [[Construct]] gets
  the constant `undefined`. It must never take in a resumed body.
- **Program fact drift:** the publish side (`dynamicConstruct`) and the take side (entries) must use the same program
  fact. If a program publishes but a constructor does not take, the slot leaks into the next call. One fact,
  `constructorsTakeNewTarget`, gates both.
- **Startup ordinals:** none touched.
- **Overlap:** `prepared-class-refusals.ts` and `function-declaration-values.ts` are #7841's and #7842's files too.
  #7844 lands first by decision, and those two then rebase on a smaller refusal module.

### Open questions for the project lead

1. Accept the zero-[[Call]]-cost invariant (constructors take, nobody else writes)? The alternative is that every
   dispatcher entry writes `undefined`: about 3 instructions per dispatched call in publishing programs, and no hidden
   contract.
2. Lift the "more than one source" class refusal in #7844, or leave it to #7842?
3. One PR or two (steps A and B)?
4. The unlock's largest next wall is static methods (30 of 62). Confirm #7841 follows #7844 as planned.
