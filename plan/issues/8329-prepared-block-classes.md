---
id: 8329
title: "Prepared IR path: a class in a block or function is a class value (members as closures of the code that evaluates the class)"
status: done
completed: 2026-12-21
assignee: ttraenkler/claude-ir-8329-block-classes
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: m
feasibility: hard
reasoning_effort: max
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [7840, 7844, 8167]
related: [7841, 7842, 8316, 8337]
# 2026-12-22: from-ast.ts +32. The closure lifter (`lowerClosureExpressionWithSignature`, `liftClosureBody`) lives
# there, and a member closure is that lifter's: the host's two hooks, the constructor in its code type and the
# member's leading parameters. The name cell, the parameter rule and the member rule are in their own modules.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Prepared IR path: a class in a block or function is a class value

Child of [#7838](7838-prepared-classes-as-values.md). #7842's census (branch
`claude/inspiring-gates-0vbz2g-7842`, unmerged) measured this family and left it out.

## Problem

`src/ir/classes/prepared-class-refusals.ts` refuses, at select:

- a class declaration that is not a top-level statement ("declared inside a block or function");
- a class expression inside a function or class unless it is "self-contained" (`selfContainedClass`: methods only,
  no heritage, no identifier but its own parameters);
- a read of a class expression's inner name.

The cause is one fact: a class member is a unit of the inventory, a function of its own with no environment, called by
its function object's trampoline. A member that reads a binding of the code around it has nowhere to read it from.

## Measured (main `f7a235c5be`, 2026-12-21)

- `benchmarks/results/probe-ir-results-m1.jsonl` of Session E (463 rows: ES2026 without Temporal plus a Temporal
  sample): 63 rows stop at "declared inside a block or function", 9 under `built-ins/Array/fromAsync`, 54 under
  `built-ins/Temporal`. All come from `harness/temporalHelpers.js` (`class MySubclass extends construct` in an
  object-literal method).
- Probe compiles (`.tmp/probe.mts`, the runner's options):
  - `function f(P) { let calls = 0; class S extends P { constructor(a) { calls++; super(a); } } }` → the refusal above.
  - `{ let x = 4; var C = class { m() { return x; } }; }` at top level is **admitted** today and then fails in the
    member unit: `identifier "x" is not in scope in <anonymous-class>_m@nested`. The unit mechanism is wrong for it.
  - `f(...xs)`, `o.m(...xs)`, `new F(...xs)` refuse ("dynamic-length spread args not in slice 8a"), and
    `super(...xs)` is refused by name (#8167). The harness shape needs all of them right behind this refusal:
    spread is #8316 (calls) and #8337 (`new`, `super`), not this issue.
- The test262 `language/` files that stop at one of the three refusals: measured below under "Result".

## Implementation Plan

### Mechanism

A class member's code is a **closure of the code that evaluates the class definition**, as a function expression's is:
it captures the bindings it reads (a cell for a written one), so each evaluation of the definition makes new member
closures over the bindings of that evaluation. The function object of the class and of each element stays what it is
today, the trampoline of `emitSourceCallableObject`: it takes `new.target`, throws on [[Call]], builds a derived
constructor's frame and completes its result. Its one difference is what it calls: a member unit, or the member's
closure, which it holds as a capture. The member closure has the member unit's contract (`classMemberContract`: the
leading `new.target`, derived frame or function object, then the parameters), so both callees are called with the same
arguments.

Which classes: **every class but a top-level class declaration.** The inventory (`liftClassMethods`,
`promoteClassMember`) no longer gives a nested class's members a unit where functions are objects.

- Top-level declarations keep units: their bindings are module globals, so a unit reads everything a closure would,
  and `declarationsReadAsValues`, the module-init plan and the export join are built on those units. Moving them is
  a change of the startup plan, not of class values; it is filed as the follow-up that would delete the unit half
  (`sourceCallableUnit` for classes, the class arm of `program-source-signatures.ts`).
- A nested class that works through units today (a top-level class expression; a "self-contained" class expression
  in a function) moves to closures. There is one mechanism per shape: `selfContainedClass` and the `misplaced`
  placement rule are deleted, and the top-level expression that captured a block binding (above) starts to work.

### The class's name

§15.7.14 steps 2–4: the class scope binds the class's name, initialized when the definition completes. On the closure
path the name is a cell in scope, which the members capture and the definition fills last. A nested declaration's cell
is its block binding as well (BindingClassDeclarationEvaluation, §15.7.15); an expression's is in a scope of its own.
A read in the heritage or a computed key, which the definition evaluates before the cell is filled, stays refused at
select (its TDZ), and so does a write of the binding. A read that precedes a nested declaration is refused as a `let`'s
is.

### Target structure

| Module | Change | Reuses | Removes |
|---|---|---|---|
| `src/ir/classes/class-accessor-safety.ts` | `liftClassMethods` / `promoteClassMember`: no member unit for a nested class where functions are objects | — | `selfContainedClass`, the non-direct arm |
| `src/ir/classes/prepared-class-refusals.ts` | no placement rule; the inner-name rule refuses only a read the definition evaluates; `readsAfterDefinition` orders by the declaration's own statement list | `symbolReads` | `misplaced`, the inner-name refusal |
| `src/ir/functions/function-declaration-values.ts` | `SourceCallableUnit` has no unit for a member without one; `emitSourceCallableObject` takes the callee's captures (heritage, member closure) and its trampoline calls the closure | `liftTrampoline`, `derivedConstruction`, `takeNewTarget` | — |
| `src/ir/classes/class-values.ts` | `emitClassValue` asks its host for a member's closure where the member has no unit, and binds the class's name (`defineNamedClass`); `lowerClassDeclaration` takes a nested declaration; `isMemberClosure` names the rule for the other modules | `classMemberContract` | the top-level-only guard |
| `src/ir/from-ast.ts` | `classValueHost` gives the member closure (`lowerClosureExpressionWithSignature` with the member contract) and a scope for the name; `liftClosureBody` adds a member's leading parameters | `leadingEnvironment`, `analyseClosureCaptures`, `liftClosureBody` | — |
| `src/ir/functions/this-binding.ts` | `enterClosure` takes no `new.target` where the unit rule (`newTargetParameter`) says it is a leading parameter | `newTargetParameter` | — |

No new module.

### Out of scope, refused by name

- Spread arguments: `super(...args)` and `new F(...args)` are #8337, on #8316's collector.
- A member with a field, static block, private name or async method; a `super` property; a closure over a derived
  constructor's `this`; a derived class in a program that reads `new.target`: unchanged refusals.
- A write of a class binding; a class in a program of more than one source.

### Tests (`tests/issue-8329-prepared-block-classes.test.ts`)

Against node, compiled on the Prepared path:

- a subclass of a constructor held in a parameter, whose constructor counts its calls and calls `super(a, b)`; instance
  and static members; accessors; the harness's `MySubclass` shape with fixed argument counts;
- captured mutable bindings, read and written from members, shared with the enclosing function;
- one class per evaluation of a block (a loop: distinct classes, distinct captured bindings, distinct prototypes);
- a class in a top-level block, in a function expression, in an object-literal method, in a class member;
- the class's name read from its members (declaration and expression), and a class expression's inner name;
- [[Call]] of a nested class throws; `new.target` in a nested base constructor;
- select: a read before a nested declaration, a write of its binding, a read of the name in the heritage.

### Acceptance criteria

**Correctness**

- No pass → not-pass on the class lists measured below and on the #7840, #7844, #7961, #8124, #8159, #8167 tests.
- JS-host (gc) output unchanged: no file of the change is on that path but `class-accessor-safety.ts`, whose rule is
  unchanged where functions are not objects.

**Code quality**

- One callee rule in the trampoline (unit or closure), one member contract for both.
- `selfContainedClass` and `misplaced` are deleted, not kept beside the new path.
- No new module, no budget grant beyond what the ratchets report.

## Result (2026-12-21)

Runs: `.tmp/run.sh` (the runner on `TEST262_COMPILER_PATH=ir`, standalone, `POOL=1`, honest oracle), base = main
`3e17f75b7d`, head = this branch with main `adcc447cba` merged. Main moved between the two; no row below depends on
that, except where said.

### test262 `language/`: every file with a nested class (433)

The list is static: a class declaration that is not a top-level statement, a class expression inside a function or a
class, or a class expression that reads its own name (`.tmp/cands.mts`).

| | pass | compile_error | fail | compile_timeout |
|---|---|---|---|---|
| base | 133 | 285 | 15 | 0 |
| head | 155 | 262 | 14 | 2 |

No pass became a non-pass. New passes: `statements/class` 13, `expressions/class` 5,
`computed-property-names/class` 4, all among the 65 below.

65 of the 433 stopped at one of the three refusals at base. At head:

- 22 pass;
- 27 reach the next select refusal: a private name (10), the class's name read in its heritage or a computed key
  (3), a field (3), a realm built-in heritage (`Error`, `Proxy`: 3), a `super` property (2), a heritage that makes a
  function (2), an async method (1), an async closure at top level (1), a write of the class's name (2: one by the
  class rule, one by `const-write` for an expression's inner name);
- 14 compile and stop at run time, each at a named abort and none with a wrong answer: a class in a generator
  function whose definition crosses a `yield` (8: the generator frame holds no cell and no string, a limit of #8123
  that a `let` captured across a `yield` has as well), ToPropertyKey of an object without `toString` (4), a heritage
  that is a bound function, a Proxy or a generator function (2);
- 2 time out compiling (a typed-array constructor in a parameter as the heritage). In one run they compiled in 27 s
  and stopped at a named run-time abort. Every file that includes `testTypedArray.js` is this slow: a file without
  a class, `TypedArrayConstructors/ctors/length-arg/init-zeros.js`, times out at 10 s on base and head alike.

Of the other 235 non-passing files, 219 are unchanged. 16 were not refused by a class rule on base: 15 aborted when the
function that holds the class ran ("unexpected statement before tail (ClassDeclaration)") and 1 failed to lower its
top-level block: a nested declaration that
nothing reads and that has no method was outside the class rules. They are refused at select now, by the member
they have (a field, a static block, a computed field key). One of them is why: without that rule
`elements/static-field-initializer-error.js` passed with its field dropped.

### The harness shape (`temporalHelpers.js`, `class MySubclass extends construct`)

The 63 rows of Session E's `probe-ir-results-m1.jsonl` (main `f7a235c5be`) that stopped at "declared inside a block
or function" (9 `Array/fromAsync`, 54 `Temporal`): none passes, as expected. 62 reach the next refusal, "class
MySubclass has a spread argument in `super(…)`" (#8337); 1 (`fromAsync/this-constructor-with-bad-length-setter.js`)
reaches "closure must have a return type annotation" (an async closure at top level).

The shape itself, with fixed argument counts, agrees with node: the first row of
`tests/issue-8329-prepared-block-classes.test.ts`.

### Tests

`tests/issue-8329-prepared-block-classes.test.ts` (8 agreement programs against node, 7 select refusals). Rows of
`issue-7840`, `issue-8159` and `issue-8192` that asserted the deleted refusals are removed or turned into agreement
rows. `issue-7844`, `issue-7961`, `issue-8124`, `issue-8167` pass unchanged.

### Deviations from the plan, and why

- **A member closure has a derived identity, not its member's source identity.** The source-unit validators
  (`population.ts`, the ABI plan, `appendLiftedSourceProvenance`) require a unit as the lexical owner of a source
  body. Consequence: `declarationOf` has no entry for a member closure, so the carrier landing of its `return` is
  named by `isMemberClosure` in `source-dynamic-contracts.ts`. Follow-up: give member closures source identity.
- **`isMemberClosure` is the one statement of "which members are closures"**, asked by `from-ast.ts` (identity),
  `source-closure-invocation.ts` (every parameter is fixed: only the trampoline calls) and the landing rule.
- **`collectMutatedLetNames`** counts a write from a constructor or an accessor as a closure's write (it counted a
  method's only), on the Prepared path.
- **`referencesOwnSuper`**: the home-object check of an object-literal method no longer sees the `super(…)` of a
  class nested in it.
- **A value id of 0 is a value.** `emitClassValue` and `classHeritageAlgorithm` tested the heritage by truthiness;
  a heritage that is a function's first parameter was linked to nothing (the prototype chain by accident of order,
  the constructor's [[Prototype]] not at all).
- **A class statement that ends a function body** is a fall-through tail (`isPreparedFallthroughTail`).
- `from-ast.ts` grows by 32 lines (granted above).

### Review and the run with #8348 (2026-12-22)

- Adversarial review by lane-async on head `678dbeaef5`: approve with nits, no wrong answer found. Both nits are
  taken: `sourceCallableUnit` guards the unit lookup instead of asserting it, and `defineNamedClass` binds the name
  through the host (`bindCell`) instead of writing the scope.
- JS-host bytes (measured by the lead, `scripts/byte-diff-corpus.mts`, sample corpus, `STRIDE=150`, base
  `7604be9a0b`): 0 of 336 binaries differ; 74 fail on both sides.
- With PR 8418 (#8348, head `4b3eb58360`) and main `14342e0bf5` merged into `678dbeaef5` in a scratch copy (run
  `both1`, the same 433 files): pass 155 → 163, nothing worse. The 8 gained are the 8 classes in a generator whose
  definition crosses a `yield`; no file moved to a whole-program refusal at the legalization.

### Follow-ups

- #8337: `new F(...xs)` and `super(...xs)`, on #8316's collector. It is the next stop of all 62 harness rows.
- Top-level class declarations as closures of the module-init code, which deletes the unit half of the trampoline.
- Source identity for member closures (finer refusal ownership inside a member).
- A cell in a generator frame: done by #8348 (see above).
