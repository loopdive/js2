---
id: 7928
title: "Prepared IR path: binding patterns over dynamic values (ES2015 §8.6.2, §14.3.3)"
status: done
assignee: ttraenkler/claude-es2015-ir
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7926]
related: [7839, 7844]
# 2026-12-08: src/ir/from-ast.ts +12 over #7926 (which grants its own +51): the dynamic arm of lowerBindingPattern
# and lowerDeclarationPattern's dynamic source, the wiring of the new module into from-ast's own pattern lowering.
# The walker itself is src/ir/dynamic-binding-pattern.ts; the entry loop replaced #7926's.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #7928 — Binding patterns over dynamic values on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone), a binding pattern could only read a
typed object or vec, and only when it was flat (no nesting, defaults, computed keys). On the dynamic lane almost every
source value is the dynamic carrier, so declarations like `var { a, b: { c = 1 } } = o` and `let [x, y = x] = arr`
failed to compile. So did parameters like `function f({ a } = {})` and `([m, n]) => …`. The ES2015 `dstr` directories
hold 4,271 test262 files.

Measured 2026-12-08 on branch #7993 (main 743f0d270 plus #7926, local IR standalone, `tests/test262-chunk-dynamic.test.ts`):

- 400 random `dstr` files: 39 pass, 333 compile errors.
- 1,000 random ES2015 files: 128 pass.

## Implementation Plan

Target structure:

- `src/ir/dynamic-binding-pattern.ts` (new): `lowerDynamicBindingPattern(pattern, source, host)`.
  - Object patterns: RequireObjectCoercible through the realm TypeError, then one `dyn.member_get` per element by its
    literal or computed key.
  - Array patterns: GetIterator's realm-array precondition `IR_DYN_FOR_OF_ARRAY` (shared with the dynamic for-of,
    #7839), then one `dyn.member_get` per index.
  - Each element takes its default through `lowerDynamicDefault`, then binds a leaf or recurses.
  - A rest element is refused by name.
  - from-ast passes the leaf binder and the initializer lowering in, as `delete-lowering.ts` does.
- `src/ir/parameter-defaults.ts` → `src/ir/parameter-entry-bindings.ts`. Review finding 2 of #7926 is resolved here:
  - `bindsInEntry` selects the parameters bound in the entry (a default, or a pattern over a dynamic argument).
  - Both function forms bind them in one left-to-right loop (`lowerEntryParameterBindings` in from-ast).
  - `refuseParameterTdzReads` walks parameters in binding order. Each default, and each pattern element's key or
    default, may read only bindings already initialized.
  - `lowerDynamicDefault` is the one "take the default when undefined" conditional, used by parameters and pattern
    elements alike.
- `lowerBindingPattern` (from-ast) sends a dynamic source to the new module. `lowerDeclarationPattern` lowers the
  initializer as a dynamic value when the typed readers cannot read the pattern (`planPropertyReads` /
  `planElementReads` is null).
- Contracts:
  - `sourceDynamicClosureSignature` and `fixedClosureParameters` accept a pattern parameter.
  - `landsInCarrier` treats a pattern's initializer as landing in the carrier.
  - The implicit-flow check accepts any `any`-flagged contextual type (a pattern's implied type is not
    `getAnyType()`).
- `emitThrowTypeErrorIfNullish` takes a `maker`, as `emitThrowTypeErrorIf` already does.

Acceptance:

- Correctness: `tests/issue-7928-prepared-dynamic-binding-patterns.test.ts` agrees with Node on:
  - nested object and array patterns, defaults and computed keys;
  - left-to-right parameter binding in declarations, function expressions and arrows;
  - TypeError on `null`/`undefined`.

  It also checks that a rest element and a TDZ read are refused by name.
- No ES5 or ES2015 pass is lost.
- Code quality: one pattern walker for dynamic sources; one entry loop and one default conditional for both function
  forms; no flag parameters.

## Adversarial review (fresh context, 2026-12-08)

Probes ran in the Prepared standalone node-agreement harness. Findings and their resolution:

1. **Bug.** An array pattern read every index without stepping the iterator. As a result, `Array.prototype[1]="p"; var [a,b]=[1]` gave `"p"` for `b`, and a default that grows the array leaked later elements. **Fixed:** `arrayIteratorStep` reads the length each step and keeps a done flag. Covered by the test "an array pattern steps the array iterator". The `dyn.member_get` of a boxed f64 index is now one helper, `dynamicIndexRead` (`dynamic-member-keys.ts`), shared with the dynamic for-of.
2. **Soundness risk.** The implicit-flow check had been widened to every `any`-flagged contextual type. **Fixed:** it is back to `getAnyType()`. `landsInCarrier` instead admits exactly what a pattern reads (`destructuredValue`): a pattern initializer, an element default, or a property or element of a literal inside one.
3. **Quality.** The plan is computed twice (`lowerDeclarationPattern` and `lowerBindingPattern`). **Kept:** these are two decisions about different things, which value to lower and how to read it. Each asks the same pure, cheap AST query, and the plan is not threaded between them.
4. **Quality.** `storeMutable` had partly dead parameters. **Fixed:** it now takes one `{ parameter, name, type, value }`. The declaration passes the rest straight to `lowerMutableParameterStorage`; the closure reads only `parameter`.
5. **Nit.** The host was built in two steps. **Fixed:** it is now one literal.

Checked and agreeing with Node: key, get, then default order; RequireObjectCoercible; `{length}` of a string; function `length` with pattern parameters; function-name inference in element defaults.

Refused or aborted at run time, never silent: an array pattern over a string; `arguments[1]` with pattern parameters; a `var` leaf redeclared.

## Result

Local IR standalone runs, branch #7993 vs this branch (same main 743f0d270):

| Set | #7993 | #7928 | Lost |
| --- | --- | --- | --- |
| 400 random ES2015 `dstr` files | 39 | 93 | 0 |
| 1,000 random ES2015 files | 128 | 166 | 0 |
| 700 random ES5 files (vs main 743f0d270) | 557 | 557 | 0 |

Remaining `dstr` gaps, all out of scope here:

- Class static and generator methods: owned by the class and generator lanes.
- `Symbol`: slice 3.
- Rest elements.
- Patterns in for-of heads, catch parameters and assignment patterns (`[a] = v`).
- Top-level `var` patterns whose leaves are script globals ("whole-program binding pattern").
- A string source (`const { length } = "abc"`).
