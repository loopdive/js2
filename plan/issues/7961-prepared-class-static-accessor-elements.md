---
id: 7961
title: "Prepared IR path: class static methods, accessors, literal computed keys and non-simple member parameters"
status: done
assignee: ttraenkler/claude-es2015-classes
created: 2026-12-09
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [7840, 7844, 7926, 7928]
related: [7885, 7488]
---

# #7961 — Class elements on the Prepared path: statics, accessors, literal keys, member parameters

Step 2 of [#7838](7838-prepared-classes-as-values.md) ("Ordering" item 2, and the literal computed keys of item 3).
That plan named the steps #7841 and #7842, but no issue file or PR was ever opened under those ids (both numbers are
unrelated pull requests), and no open PR or live branch moved the family on 2026-12-09. The project lead authorised
taking the family from the stalled lane (ES2015 goal, 2026-12-09). The representation and the decisions of #7838
stay binding, except decision 2, which this issue does not need (see "Decisions").

## Problem (measured)

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) a class was a value only when every
member was an instance method or the constructor with a simple parameter list (#7840, #7844). Select refused:

- a static method ("has a static method (#7841)");
- an accessor, instance or static ("has an accessor (#7841)");
- a literal computed key (`['m']() {}`, "has a computed key (#7842)");
- a member with a default or pattern parameter ("has a parameter list that is not simple"), although functions bind
  both since #7926 and #7928;
- a class expression's member with such a parameter ("a member the unit inventory gives no unit of its own").

Measured 2026-12-12 on main `9fc113ab1`, local IR standalone run (`tests/test262-chunk-dynamic.test.ts`), on
300 random files of the 2,271 ES2015 files under a `/class/` directory (`language/statements/class`,
`language/expressions/class`, `language/computed-property-names/class`): 39 pass, 259 compile errors, 2 fail. First
refusal per file: static method 96, parameter list not simple 50, generator method 47, `extends` 21, accessor 14,
computed key that runs code 11, other 22.

## Implementation Plan

Target structure (no new module; each change sits in the module that owns the concern):

- **Value: `src/ir/class-values.ts`.** `ClassMemberDeclaration` covers accessors. `emitClassValue` defines every
  method and accessor in source order through one `defineElement`: the home is the prototype or, for a static
  element, the constructor; the descriptor field is `value`, `get` or `set`. The key is `propertyKeyFunctionName`
  (identifier, string, number, literal computed key), which the function object's name already uses.
- **Refusals: `src/ir/prepared-class-refusals.ts`.** The static, accessor and literal-computed-key refusals are
  deleted. The parameter refusal asks `entryBindingRefusal`. `static constructor() {}` (a static method without a
  name node) is refused by name.
- **Parameters: `src/ir/parameter-entry-bindings.ts`.** `entryBindingRefusal(parameters)` names what an all-dynamic
  function's entry does not bind: a rest or optional parameter, a rest element, a TDZ read. The TDZ walk is shared
  with `refuseParameterTdzReads` (one walk, `readsParameterInTdz`), not copied.
- **Units: `src/ir/identity.ts`.** Inventory option `nestedClassMemberUnits`: every constructor and method of a class
  directly inside a unit is a terminal unit, whatever the class's shape. Only the whole-program producer sets it, and
  only on the function-object lane (`createsFunctionObjects`), so every other inventory is unchanged.
- **Direct calls: `src/ir/program-source-direct-calls.ts`.** A class expression's member is planned under its own
  unit, not under the code its class is defined in.
- **Dynamic flows: `src/ir/source-dynamic-contracts.ts`.** `dispatchedArgument` also takes the arguments of `new` of
  a dynamic value and the elements of an array literal passed to a dispatched call: a member's pattern parameter gives
  its argument an implied tuple or object type that is the checker's, not a contract.

Reuses: `emitSourceCallableObject` (one trampoline for every source callable), `lowerFunctionAstToIr` with #7926 /
#7928's entry bindings for member parameters, `js.object.descriptor-define` (the realm half of
`Object.defineProperty`), `propertyKeyFunctionName`. Removes: `METHOD_DESCRIPTOR` and the method-only define, three
select refusals, and the second TDZ walk a select refusal would otherwise need.

Acceptance:

- Correctness: `tests/issue-7961-prepared-class-elements.test.ts` agrees with Node on static methods (descriptor,
  `this`, no [[Construct]]), accessors (shared property, static, descriptor, names), replacement in source order,
  string / numeric / literal computed keys, default and pattern parameters in every member kind and in class
  expressions, and pins each refusal by name.
- No ES5 or ES2015 pass is lost.
- Code quality: one definition arm for methods and accessors, static or not; no `loc-budget-allow:` or
  `func-budget-allow:` grant; `from-ast.ts` unchanged; no change to an ordinary-pipeline class file or to
  `collectModuleInitPopulation`.

## Decisions (project lead away; decided by best judgment)

1. **No realm change for static elements.** #7838 decision 2 planned a gated realm change so `js.object.define-data` /
   `define-accessor` could take a function object. `js.object.descriptor-define` already takes any object the kernel
   serves (it is what `Object.defineProperty(C, …)` calls), so `defineElement` uses it for both homes, with an
   attributes object without a prototype (ToPropertyDescriptor reads nothing a program can add). Cost: five realm
   calls per element instead of one, at class definition only. Benefit: no new contract, and the program analyses that
   key on `js.object.define-*` (`native-object-access-requirements.ts`) see nothing new.
2. **One arm for both homes.** Prototype methods moved from `define-data` to the same `descriptor-define` call, so a
   method and an accessor, static or not, differ only in two arguments.
3. **Member refusals stay at select.** A refusal inside a member body is still the program's, not an abort body
   (#7885, not taken here), so what the entry lowering refuses of a parameter list is asked at select first.
4. **A class expression's members are units by an inventory option**, not by widening
   `isBoundedPreparedNestedOrdinaryClass`, which the ordinary pipeline reads.

## Adversarial review

(pending)

## Result

(pending)
