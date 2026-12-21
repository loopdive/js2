---
id: 8329
title: "Prepared IR path: a class in a block or function is a class value (members as closures of the code that evaluates the class)"
status: in-progress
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
# 2026-12-21: from-ast.ts +30. The closure lifter (`lowerClosureExpressionWithSignature`, `liftClosureBody`) lives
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
