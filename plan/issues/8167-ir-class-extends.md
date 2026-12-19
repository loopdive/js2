---
id: 8167
title: "Prepared IR path: class extends clause — heritage evaluation, derived constructors, super(…) calls"
status: done
assignee: ttraenkler/claude-ir-class-extends
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [7840, 7844, 8159]
related: [7488, 7961]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-19 (#8167): +7 lines; the three seams only lowerFunctionAstToIr and lowerCall own: a derived
  # constructor's frame leads its scope (one call, `leadingEnvironment`), its entry binds no receiver `this`, its empty
  # body completes with `undefined`, and `super(…)` dispatches to `derivedSuperCall` before the ordinary pipeline's
  # class-shape arm. The logic lives in derived-constructors.ts.
  - src/backend/wasmgc/resources/native-source-objects.ts
  # 2026-12-19 (#8167): +5 lines; the row of the new realm contract `js.object.set-prototype-link`, next to its
  # `create-with-prototype` sibling (the body is in source-object-bodies.ts).
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-19 (#8167): +2 lines, the derived constructor's entry `this` and empty-body seams above.
---

# #8167 — `extends` on the Prepared path

## Problem (measured)

Subset: the ES2015 edition files (`/home/user/lanes/es2015.txt`) under `language/{statements,expressions}/class/`,
`language/expressions/super/` and `language/expressions/new.target/` whose source contains `extends`: 242 files.
`prepared-census.mts --harness real --jobs 1` on main ab39d8638 (2026-12-19): 30 pass; **185 refuse with "evaluates its
extends clause at its definition"**. Of those, ~100 subclass a realm built-in (`subclass-builtins`,
`subclass/builtin-objects`: Array, Error, Map, Promise, …), ~85 a user class or function, or `null`.

## Implementation Plan

First slice: user-class and function heritage, `extends null`, `extends Object`, `super(…)` calls; refused by name:
built-in heritage other than `Object`, `super` properties, and anything that could observe the derived constructor's
[[Prototype]] link, which the realm cannot make yet (a source closure's [[Prototype]] is fixed to Function.prototype,
and the ordinary object's link field holds ordinary objects only).

1. **Definition** (`class-values.ts` `emitClassValue`, §15.7.14 step 8): the heritage is evaluated first (before the
   computed keys), the class's function object holds it as its trampoline's one capture, and the front-end helper
   `__ir_class_heritage(heritage, prototype)` (`program/dynamic-class-heritage.ts`, written with `new`'s chains of
   `dynamic-function-operations.ts`: `whereConstructor`, `getPrototype`, `throwing`) checks IsConstructor and the
   heritage's `prototype` (object or null, else TypeError) and links the class's fresh `prototype` to it through the new
   realm contract `js.object.set-prototype-link` (`source-object-bodies.ts`; emitted only where called, so other
   programs' bytes are unchanged). A protoParent that is a function or an exotic object is the run-time abort.
2. **Construction** (`derived-constructors.ts`, the trampoline in `function-declaration-values.ts`): `new` already
   makes the new object from new.target's `prototype` (`dynamicConstruct`), which is the object the chain's base would
   make (a class's `prototype` is fixed, so the earlier read is not observable). `super(…)` is
   `__ir_super_construct(parent, object, vector)`: a source parent runs with the object as `this` (after the
   construct record its class trampoline takes) and an object result replaces it; `Object` answers the object; any
   other built-in is the run-time abort; a non-function (`extends null`) is a TypeError.
   - No `constructor`: the trampoline runs `super(...args)` over every argument (the dispatcher's extras joined to an
     empty vector), no array iterator.
   - A `constructor`: its unit leads with the frame (`leadingDerivedFrame`, `leadingEnvironment`): heritage, new
     object, and the record of the `this` binding — a null-prototype realm object, since a unit's parameters must be
     carriers (a ref cell is refused at the ABI). `this` reads it (ReferenceError while unbound,
     `this-binding.ts`); `super(…)` evaluates its arguments, constructs, throws the ReferenceError of a second
     binding, binds. The trampoline completes (§10.2.2 steps 10–12) with `__ir_derived_result`: object → it,
     `undefined` → the bound `this` (ReferenceError if none), else TypeError.
3. **Select** (`prepared-class-refusals.ts`): `extends` no longer refuses the definition; `heritageRefusal` refuses
   a heritage that makes a function, a realm built-in other than `Object`, and while the constructor link is missing
   (not for `extends null`, whose constructor keeps Function.prototype): a read of the class other than `new`, a call,
   `instanceof`, `.prototype` or another heritage; a static member; a program that reads `new.target` (the construct
   record names the callee alone) or names `hasInstance`. `derivedConstructorRefusal` admits only a derived
   constructor's own `super(…)` call (no spread argument) and its own `this`. The heritage is a TDZ read of the class's
   binding like a computed key.

Acceptance: the sampled refusals turn into passes where nothing else blocks, 0 lost; full ES5 1,200-file guard 0
pass→not-pass; `scripts/prepared-byte-identity.mts` unchanged; Node-agreement tests in
`tests/issue-8167-ir-class-extends.test.ts`. Code quality: no new IR instruction kind; the legalization algorithms
reuse `new`'s chains (three helpers exported, not copied); one module per concern (front end
`derived-constructors.ts`, legalization `dynamic-class-heritage.ts`); the trampoline's derived arm sits beside its
new.target and function-object arms.

## Result

Measured 2026-12-19 on base ab39d8638 vs this branch, Prepared census `--harness real --jobs 1`:

| Run | Base pass | Branch pass | Won | Lost |
| --- | --- | --- | --- | --- |
| ES2015 class/`extends`/`super` subset (242 files) | 30 | 56 | 26 | 0 |
| ES5 guard (`s5.txt`, 1200 files) | 991 | 1000 | 9 | 0 |

`scripts/prepared-byte-identity.mts`: 805 rows, identical on base and branch.

Remaining branch refusals in the subset: 95 realm built-in heritage, 25 `super` references other than the own
`super(…)` call, 13 reads as a value, 15 classes nested in a block or function (#7842), 5 `arguments` uses, plus 5
GeneratorFunction subclass files that abort at run time by name (`super()` of a realm built-in other than Object,
unmodelled `%GeneratorFunction.prototype%`).

Known gap, not refused: an instance's `constructor` (the class) looked up for a key only the heritage's constructor
owns answers Function.prototype's (the link above). The test262 harness itself reads `constructor` members, so a
syntactic refusal would refuse every file; the next slice links the constructor (the realm's source-closure
[[Prototype]]) and removes the read restriction with it.

Next slices: the constructor's [[Prototype]] link (then static members, `.constructor` lookups, reads as values),
`super` properties through the home object, `new.target` propagation through `super` (the construct record must carry
new.target beside the callee), spread arguments in `super(…)`, and derived classes of realm built-ins (their
[[Construct]] from new.target's `prototype`).
