---
id: 8159
title: "Prepared IR path: class definition evaluation — computed method/accessor keys, array rest in member parameter patterns"
status: done
assignee: ttraenkler/claude-ir-class-definition-evaluation
created: 2026-12-18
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
depends_on: [7840, 7961, 8109, 8124]
related: [7488, 7928]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-19 (#8159): +7 lines; classValueHost(cx), the sibling of dynamicPatternHost, gives the class
  # value its computed-key lowering (lowerDynamicStoreOperand), which only from-ast owns.
---

# #8159 — Class definition evaluation on the Prepared path

## Problem (measured)

Census of a 300-file random sample (seed 8159) of the ES2015 `language/{statements,expressions}/class/` files
(2,246 in the edition), `prepared-census.mts --harness real --jobs 1`, on main bedad052d (2026-12-18): 164 pass.
The not-passing files by select refusal:

| refusal | files |
| --- | ---: |
| "has a rest element in a parameter pattern" (`entryBindingRefusal`) | 37 |
| "evaluates its extends clause at its definition" | 27 |
| "evaluates a computed key at its definition" | 13 |
| generator method frame "cannot hold value N of type closure" | 12 |

The rest-element refusal dates from #7961, before array rest elements were lowered (#8109,
`dynamic-binding-pattern.ts` `arrayRest`); only an object rest element (ES2018) is still refused there.
`extends` needs derived constructors, `super` and OrdinaryCreateFromConstructor of realm constructors: its own issue.

## Implementation Plan

1. **Rest elements** (`parameter-entry-bindings.ts`): `entryBindingRefusal` refuses an object rest element at any
   depth (what `dynamic-binding-pattern.ts` still demotes), no longer an array rest element.
2. **Computed keys of methods and accessors** (§15.7.14 step 29, §13.2.5.4, §10.2.9):
   - `class-values.ts` `emitClassValue` evaluates each element's key in element order, before the element's
     function: a literal key stays its text; any other key is lowered by `ClassValueHost.lowerDynamic` (the member
     `DynamicPatternHost` declares; from-ast's `classValueHost(cx)` binds it to `lowerDynamicStoreOperand`),
     converted once by `PROPERTY_KEY_HELPER`, and names the function through `KEY_FUNCTION_NAME_HELPER`. `defineElement` takes the key value; the realm's
     `descriptor-define` already takes a computed key (`COMPUTED_KEY_CONTRACTS`) and throws DefinePropertyOrThrow's
     TypeError (`static ["prototype"]`).
   - The two helpers sit with their siblings in `program/dynamic-realm-calls.ts` and are expanded by
     `HELPER_ALGORITHMS`: `dynamicPropertyKey` reuses `toPropertyKey` (`dynamic-object-statics.ts`);
     `dynamicKeyFunctionName` reuses `descriptionOf` (`dynamic-symbol.ts`, as `symbolDescriptiveString` does).
   - `emitFunctionObjectInit` / `emitSourceCallableObject` take a `FunctionObjectName`: a constant or a native
     string value, the key's part only: `emitFunctionObjectInit` adds an accessor's `get `/`set ` prefix for both, so
     the prefix rule has one home (`accessorNamePrefix`). No new IR instruction kind.
   - `program-source-direct-calls.ts`: a call in a member's computed key is planned under the code that defines the
     class (the class statements of `preparedModuleInitPopulation` included), not under the member's unit.
   - `prepared-class-refusals.ts`: `runsCode` no longer counts a method's or accessor's computed key (a field's still
     refuses); a read of a class declaration's binding inside a computed key is a TDZ read (refused); a computed key
     that makes a function is refused (the inventory owns such a closure by the class, which no unit lifts).
     `evaluatedKey` (the expression a computed key evaluates, none for a literal key) moves to `class-values.ts`, one
     owner for both; a computed-key entry of `classDefinitionExpressions` carries its member and name, so no cast.

Acceptance: the sampled refusals above turn into passes where nothing else blocks; full ES5 1,200-file guard 0
pass→not-pass; `scripts/prepared-byte-identity.mts` output unchanged; Node-agreement tests in
`tests/issue-8159-ir-class-definition-evaluation.test.ts`. Code quality: no duplicated predicate or conversion (the
key conversion and the symbol description are the existing legalization helpers), no new module, siblings' shape.

## Result

Same 300-file sample, branch vs base bedad052d: **164 → 206 pass (+42, 0 lost)**: 34 of the 37 rest-element files
(the other three: two reads of a top-level `let length`, a function-scope issue unrelated to classes, and one
eval-harness abort), 8 of the 13 computed-key files (the other five: classes in functions, keys that make a function).
ES5 guard (`/home/user/lanes/s5.txt`, 1,200 files) vs `w13/s5-base.jsonl`: 991 → 991, 0 lost. Byte identity: 805
programs, empty diff.

Still refused: `extends` (next slice), decorators, field keys, keys that make a function, closures held across
`yield` in generator methods (#8124 frame values).
