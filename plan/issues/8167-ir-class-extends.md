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
  # 2026-12-19 (#8167): +8 lines; the three seams only lowerFunctionAstToIr and lowerCall own: a derived
  # constructor's frame leads its scope (one call, `leadingEnvironment`, decided once by `takesDerivedFrame`), its entry binds no receiver `this`, its empty
  # body completes with `undefined`, and `super(…)` dispatches to `derivedSuperCall` before the ordinary pipeline's
  # class-shape arm. The logic lives in derived-constructors.ts.
  - src/backend/wasmgc/resources/native-source-objects.ts
  # 2026-12-19 (#8167): +14 lines; the rows of the two new realm contracts `js.object.set-prototype-link` (next to
  # its `create-with-prototype` sibling) and `js.object.link-constructor-heritage` (next to `init-function`); the
  # bodies are in source-object-bodies.ts and source-function-object-bodies.ts.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-19 (#8167): +3 lines, the derived constructor's entry `this` and empty-body seams above and the one
  # `takesDerivedFrame` decision they read (the ordinary pipeline's `_init` constructor takes no frame).
  - src/ir/source-plain-objects.ts::programObjects
  # 2026-12-19 (#8167): +4 lines, the `derivedClasses` program flag (its `let`, its one test in the existing visitor,
  # its spread into the answer), the shape of its `delegatesYield` sibling: the source scan is one walk.
---

# #8167 — `extends` on the Prepared path

## Problem (measured)

Subset: the ES2015 edition files (`/home/user/lanes/es2015.txt`) under `language/{statements,expressions}/class/`,
`language/expressions/super/` and `language/expressions/new.target/` whose source contains `extends`: 242 files.
`prepared-census.mts --harness real --jobs 1` on main ab39d8638 (2026-12-19): 30 pass; **185 refuse with "evaluates its
extends clause at its definition"**. Of those, ~100 subclass a realm built-in (`subclass-builtins`,
`subclass/builtin-objects`: Array, Error, Map, Promise, …), ~85 a user class or function, or `null`.

## Implementation Plan

User-class and function heritage, `extends null`, `extends Object`, `super(…)` calls, and the derived constructor's
[[Prototype]] link; refused by name: built-in heritage other than `Object`, `super` properties, spread `super`
arguments and programs that read `new.target`.

1. **Definition** (`class-values.ts` `emitClassValue`, §15.7.14 steps 8 and 13): the heritage is evaluated first
   (before the computed keys), the class's function object holds it as its trampoline's one capture, and the front-end
   helper `__ir_class_heritage(heritage, prototype, constructor)` (`program/dynamic-class-heritage.ts`, written with
   `new`'s chains of `dynamic-function-operations.ts`: `whereConstructor`, `getPrototype`, `throwing`) checks
   IsConstructor and the heritage's `prototype` (object or null, else TypeError), links the class's fresh `prototype`
   to it (realm contract `js.object.set-prototype-link`, `source-object-bodies.ts`) and links the constructor to the
   heritage (`js.object.link-constructor-heritage`). A protoParent that is a function or an exotic object is the
   run-time abort. Both contracts are emitted only where called, so other programs' bytes are unchanged.
2. **The constructor's [[Prototype]]** (realm): a source closure's [[Prototype]] was implicit (Function.prototype, or
   %GeneratorFunction.prototype% by its bag's brand). `link-constructor-heritage` replaces the closure's bag by a
   `$DerivedConstructorBag`: the ordinary object's fields and one `[[Prototype]]` slot, reserved only where the program
   uses the contract (`native-realm.ts`, one table `ORDINARY_SLOT_SUBTYPES` with the ASCII method bag and Date, which
   folds their two copy-pasted reservers). The kernel reads the slot in its three closure arms:
   `sourceClosurePrototype` ([[GetPrototypeOf]]), the lookup's source-closure arm (the walk continues at the
   heritage) and the hinted data get (no Function.prototype shortcut). A function's chain walk in the legalization
   (`functionChainAnswer`) models built-in prototypes only, so in a program with derived classes (`derivedClasses`,
   `source-plain-objects.ts`) a function `prototype` there is the run-time abort.
3. **Construction** (`derived-constructors.ts`, the trampoline in `function-declaration-values.ts`): `new` already
   makes the new object from new.target's `prototype` (`dynamicConstruct`). `super(…)` is
   `__ir_super_construct(parent, object, vector)`: a source parent runs with the object as `this` and an object result
   replaces it; `Object` answers the object; any other built-in is the run-time abort; a non-function
   (`extends null`) is a TypeError.
   - No `constructor`: the trampoline runs `super(...args)` over every argument, no array iterator.
   - A `constructor`: its unit leads with the frame (`leadingDerivedFrame`, `leadingEnvironment`): heritage, new
     object, and the record of the `this` binding — a null-prototype realm object, since a unit's parameters must be
     carriers (a ref cell is refused at the ABI; the typed slot is
     [#8173](8173-ir-derived-this-frame-slot.md)). `this` reads it (ReferenceError while unbound); `super(…)`
     evaluates its arguments, constructs, throws the ReferenceError of a second binding, binds. The trampoline
     completes (§10.2.2 steps 10–12) with `__ir_derived_result`.
4. **Select** (`prepared-class-refusals.ts`): `heritageRefusal` refuses a heritage that makes a function, a realm
   global other than `Object` (`undefined`, which has no declaration, is the run-time TypeError), and a program that
   reads `new.target` (the construct record names the callee alone, so a parent would see itself).
   `derivedConstructorRefusal` admits only a derived constructor's own `super(…)` call and its own `this`; a spread
   argument has its own reason.

Acceptance: the sampled refusals turn into passes where nothing else blocks, 0 lost; full ES5 1,200-file guard 0
pass→not-pass; `scripts/prepared-byte-identity.mts` unchanged; Node-agreement and named-abort pins in
`tests/issue-8167-ir-class-extends.test.ts`. Code quality: no new IR instruction kind; the legalization algorithms
reuse `new`'s chains; the realm's derived arm sits beside the generator-function arm in each kernel body; one
module per concern (front end `derived-constructors.ts`, legalization `dynamic-class-heritage.ts`).

## Result

Measured 2026-12-19 on base ab39d8638 vs this branch, Prepared census `--harness real`:

| Run | Base pass | Branch pass | Won | Lost |
| --- | --- | --- | --- | --- |
| ES2015 class/`extends`/`super` subset (242 files) | 30 | 65 | 35 | 0 |
| ES5 guard (`s5.txt`, 1200 files, `--jobs 1`) | 991 | 1000 | 9 | 0 |

`scripts/prepared-byte-identity.mts`: 805 rows, identical on base and branch.

Next slices: `super` properties through the home object, `new.target` propagation through `super` (the construct
record must carry new.target beside the callee), spread arguments in `super(…)`, a function's chain walk through
program functions (`isPrototypeOf`), derived classes of realm built-ins (their [[Construct]] from new.target's
`prototype`), and the typed `this` slot ([#8173](8173-ir-derived-this-frame-slot.md)).

### Merge-queue fix (2026-12-19)

The first queue runs (e.g. merge_group run 50463578993) parked on the hybrid IR floor (`check:ir-only -- --policy=hybrid`:
`website/playground/examples/js/classes.ts`, standalone emitted 29 < 38) and three equivalence cases (#7156, #7223,
#423 struct-field-index). Cause: the derived frame keyed on `isDerivedConstructor` alone, so the ordinary pipeline's
derived constructor (legacy `_init` ABI) also took the frame parameters and skipped its receiver `this`, and its body
no longer lowered. `takesDerivedFrame` now requires the class-value unit (no `_init` shape); pinned by the ordinary
pipeline case in `tests/issue-8167-ir-class-extends.test.ts`. `issue-tests-pinned` (#1712, #3520) fails on main too.
