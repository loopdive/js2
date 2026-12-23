---
id: 8336
title: "Prepared IR path: public class fields, defined by initializer units of the class"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2022-class-elements
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: class-fields
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [7840, 7844, 8159, 8167]
related: [7446, 7488, 7961]
loc-budget-allow:
  - src/ir/identity.ts
  # 2026-12-23 (#8336): the file crosses 1,500 lines by 13: `processClass` makes the two initializer units of a
  # top-level class declaration and hands them the per-field support units. The class walk stays one function.
func-budget-allow:
  - src/ir/from-ast.ts::lowerFunctionAstToIr
  # 2026-12-22 (#8336): +6 lines, the two guarded statements above.
---

# #8336 — public class fields on the Prepared path

## Problem (measured)

On the standalone Prepared path a class with any field is refused at select ("has a field"), and a top-level class
with a static field initializer is refused by `<module-init>` (`static-class-initialization`).

Cluster: the ES2022 files that do not pass on the IR path, 4,765 files (official run on main 16b7a835, 2026-12-21).
Of them **475** use public fields only (no private name, no async method, no static block, no top-level await, not a
negative test; `language/{statements,expressions}/class/elements` and a few siblings). All 475 are non-passing by
the cluster's definition.

## Implementation Plan

Revised 2026-12-22 after review. The first version lowered an instance initializer inside the constructor's unit, so
it saw the constructor's parameters and locals; it bound `this` only where the constructor's own text named it; and it
ran static initializers with the script's strictness. An initializer is code of its own (§15.7.10 makes each one a
method with an empty parameter list, §11.2.2 makes all class code strict), so it now has units of its own.

Public instance and static fields. Refused by name: a private name, an auto-accessor, an instance field's computed
key (#8356), a `super` property or a direct `eval` in an initializer, and a static block.

1. **Two unit kinds** (`shared/contracts/ir-unit-inventory.ts`): `class-instance-initializer` and
   `class-static-initializer`, terminal, one of each per class that has such elements, made by `processClass` under the
   inventory option `classValues` (the lane that makes function objects; #8421's option for member closures, too). The existing per-field support
   units belong to them instead of to the constructor or `<module-init>`. A class without fields gets neither, so its
   program's inventory and bytes stay as they were; a class without a `constructor` keeps its implicit constructor as
   the support unit it is on main.
2. **Identity** (`planning-identity.ts`): a class node already keys its implicit constructor in
   `unitIdByDeclaration`, so the two units have their own lookup, `classInitializersByDeclaration`.
3. **Body** (`classes/class-initializers.ts`, new): both units take the receiver as `this`, then one property key for
   each static computed key, answer nothing and define their fields in order (§7.3.32 DefineField). They are lowered as
   module-init is, from a synthetic function without statements and one `lowerFunctionAstToIr` option, strict.
4. **Calls**: the static unit after every element, once the class's binding is initialized (§15.7.14 step 31), with
   the keys the definition evaluated in element order. The instance unit where [[Construct]] runs
   InitializeInstanceElements: the class's trampoline *is* its [[Construct]], so a base class's calls the unit before
   the constructor's code (§10.2.2 step 6, ahead of its parameters) and an implicit derived one's after its
   `super(...args)`; an explicit derived constructor calls it after each `super(…)` (§13.3.7.1 step 12). One site
   serves a base class with and without a `constructor`, and no constructor unit has to bind `this` for its fields.
5. **Strict definition code** (`from-ast.ts` `classValueHost`): a class's computed keys and heritage are class code
   too, so their one lowering hook is strict. This also fixes a method's computed key, which is sloppy on main.
6. **Direct calls** (`program-source-direct-calls.ts`): one rule for a class element whose code another terminal unit
   owns, a member or an initialized field: the code that defines the class visits its computed key alone.
7. **Heritage value** (`class-values.ts`): tested against `undefined`; value id 0 is a value (a module-init chunk
   starts at 0), and the truthiness test lost the prototype link.

Reused: `defineElement` (parametrized by enumerability), `lowerNamedDefinition` shared with the object literal,
`emitComputedElementKey` split into key and function name. Not reused: `class-instance-initializers.ts`, which
collects for the class-struct lowering: it leaves out fields without an initializer and gives up on a class with a
dynamic key, both of which this path defines.

Removed from the first version: the synthetic constructor and its two maps, `unitCodeRoots` in four scans, the
`leadingInstance` contract flag, the constructor-entry hook in `lowerFunctionAstToIr`, the rebinding of `this`, and the
refusal of more than one `super(…)` site. `isStaticElement` (`shared/class-syntax.ts`) replaces the copies of the
static-modifier test under `src/ir`.

Kept on purpose: `classFields` leaves out a private field or an auto-accessor without an initializer. A class that
nothing reads and that only declares `#x;` defines nothing observable and compiles on main; 53 passing guard files (52
of them `language/identifiers/*-class*.js`) are such classes with a private field and one is with an auto-accessor, and
counting those as fields would refuse them. The lowering of each kind removes its half of the exemption.

Second review, 2026-12-22: `isErasedField` (`shared/class-syntax.ts`) is the one answer that a TypeScript `declare` or
`abstract` field defines nothing, evaluates no key and refuses nothing. An instance field of a derived class is defined
by the whole `Object.defineProperty`, since the base constructor may return any object (#8404). `classInitializerOf`
is the one step from a unit to its initializer, `leadingEnvironment` binds the unit's parameters with the other leading
ones, and `makeUnitSynthetic` makes both synthetic functions.

Re-check, 2026-12-22: the initializer of an erased field has no unit on this path; the inventory (`identity.ts`)
decides that, and the module-init plan and the source-map capture ask it. The ordinary pipeline still compiles such an
initializer, so its inventory keeps the unit. The calling convention of the initializer units is a module of its own
(`classes/class-initializer-units.ts`) that imports none of the class value modules: with it in `class-initializers.ts`,
the entry of every unit (`this-binding.ts`) imported the class values, which import it.

After #8421 (2026-12-23, main 583772d322 merged): only a top-level class declaration's members are units, so only its
initializers are. Any other class's are closures of the code that evaluates the definition, with the same contract and
the same body (`emitInitializerClosure` calls `emitClassInitializer`). The static one runs at the end of the definition.
The class's trampoline holds the instance one, after the heritage and the constructor's closure; an explicit derived
constructor captures it, as an arrow captures `this`, and runs it where `super(…)` returns. The capture analysis takes
an initializer as it takes a function, and so do the two analyses that give a shared variable a cell
(`isFieldInitializer`). `liftedBodyContext` replaces the two copies of a lifted body's context in `from-ast.ts`, and
`captureArguments` the loop there.

Known gaps, each refused by name or with its own issue: a member's read of a shadowed `NaN` (#8453); a `let` of a
top-level loop, or a rewritten one of a top-level block, read from a class in it, as from a function in it.

What follows fits the same units: private fields and accessor storage are further elements of the ordered list, private
methods are installed at the start of the same unit, an instance field's computed key is evaluated with the static
ones and stored, and a static block is an element of the static unit with a `var` scope of its own.

Acceptance: every review finding has a Node-agreement test; the 212 files of the first version still pass and no guard
file is lost; programs without fields keep their bytes. Code quality: one module for initializers, one static
predicate, no per-lane copy of a constructor, and no caller that repeats which class has which unit.

## Result

Measured 2026-12-22 with `scripts/ir-census/prepared-census.mts --harness real` on c699738e4d (this branch with main
14342e0bf5 merged). "Before" is the first version's run of 2026-12-21 on base f7a235c5be; the guard list is every file
that passed there with `class` in its path and every 40th other passing file.

| Run | Before (base) | This branch |
| --- | --- | --- |
| Files with public fields only (475) | 0 pass | 205 pass |
| The first version's 212 passes in the cluster of 4,765 | 5 pass | 210 pass |
| Guard (3,876 files; 1,412 negative tests are skipped) | 2,464 pass | 2,463 pass |

- The guard file lost was `grammar-field-accessor.js`, an unread class that declares auto-accessors without
  initializers. `classFields` leaves those out since then; on eca860efab (main 23f541439f merged) the file passes, and
  so do the 210 again.
- The two of the 212 that no longer pass declare private fields with initializers in a class nothing reads
  (`grammar-privatename-classelementname-initializer*.js`). The base refuses them too; private fields bring them back.
- The rest of the cluster was not run again, so 210 is a lower bound. The whole guard was not run again on eca860efab.
- `scripts/prepared-byte-identity.mts`: 805 rows, identical on main 23f541439f and eca860efab.

What still blocks the 475: 170 an instance field's computed key (#8356), 45 a direct `eval` in an initializer, 27 a
`const f = function () {}` read from another unit or module-init chunk (not class code: a plain function that reads one
fails on main too), 8 a class inside a function (#7842), and single causes: a field defined on a Proxy (#8404, fixed since), `super`
or an indirect `eval` in an initializer, `in` over a module binding, a string element access after ASI.

`tests/issue-7500-…` (1 case), `tests/issue-3522-super-accessor` (4), `tests/issue-3522-private-method-call-sites` (2)
and `tests/issue-3525-source-map-frontend-origins` (1) fail on main without this change as well.
