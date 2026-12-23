---
id: 8691
title: "Prepared path: parenthesized targets, scoped built-in names, `with (arguments)` and carrier operands"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: arguments
goal: ir-full-coverage
sprint: current
related: [7354, 8269, 7106, 8004]
assignee: "ttraenkler/claude-es5"
# 2026-12-23: +13 lines in the assignment, compound and update arms that already live there: each peels its target's
# parentheses, and `+` and the static predicates hand an operand to the carrier. The mechanisms are in their modules.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #8691 Prepared path: parenthesized targets, scoped built-in names, `with (arguments)` and carrier operands

## Problem

A mixed residue of ES5 files (clusters C-arguments, C-misc and X-carrier) does not pass on the standalone Prepared
path. Run of the 29 files on main 4d55a254a3, 2026-12-23, `TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`:
12 pass, 17 do not.

| Files | Cause | Where |
| --- | --- | --- |
| `assignment/target-cover-id` | `(x) = 1` is refused: only a bare left side is lowered | this issue |
| `harness/assert-throws-custom-typeerror` | the global `TypeError` is refused because a function inside a function has that name | this issue |
| `harness/nans` | `Number.isNaN` refuses an operand on the dynamic carrier | this issue |
| `S13.2.2_A18_T1`, `_T2` | a `with` in the body keeps the arguments object from being built | this issue |
| `addition/S11.6.1_A3.2_T1.2` | `{} + function` is refused | this issue |
| `harness/deepEqual-array`, `-deep`, `-mapset` | `Symbol.toStringTag in v` aborts where `v` does not have the key | this issue |
| `annexB/…/start-and-length-as-numbers`, `harness/compare-array-arguments`, `annexB/…/RegExp-control-escape-russian-letter`, `harness/deepEqual-object` | spread, generator frame and closure capture | open PRs 8339, 8539, 8630, 8532 |
| `annexB/…/block-decl-func-skip-arguments` | a block function named `arguments` hides the function's arguments object | open, see Result |
| `harness/deepEqual-primitives` | abort for an unsupported value in the module body | open |
| `arguments-object/10.6-13-a-2`, `-3` | `arguments.callee.caller` is null (#7489) | not here |

## Implementation Plan

1. **Parenthesized targets.** `lowerAssignmentValue`, `lowerPropertyAssignment`, `lowerCompoundTarget` and
   `lowerUpdateTarget` (`src/ir/from-ast.ts`) peel the target once. Every analysis that looked for a write by
   `ts.isIdentifier(node.left)` asks one new shared predicate, `assignedIdentifier` (`src/shared/binding-writes.ts`,
   beside `updatedIdentifier`), so a write it could miss is not admitted. The per-file copies of that test go.
2. **Pristine built-in by binding, not by name.** `bindingFacts` (`src/ir/realm/builtin-global-binding.ts`) records
   whether a binding or assignment of a name may reach the global one. A read is pristine when none can and no scope
   around it binds the name. A below-script binding in another source still refuses: a direct eval's text reads its
   caller's scopes.
3. **`Number` predicates of a carrier.** `static-predicates/lowering.ts` tests the carrier for a number and applies the
   existing `numberTest` to the unboxed value. The legalization's `tag.test` gets the number kind in one table.
4. **`+` with an operand no proof covers.** On the Prepared lane `provenAdditiveOperands` puts both on the carrier.
   `logicalOperandCarrier` becomes `operatorOperandCarrier`, so a value without a carrier refuses by name here too.
5. **`with` and `arguments`.** `mappedArgumentNames` no longer stops at a `with`: names in the body resolve through the
   object environment and then the function's bindings.
6. **`Symbol.x in v`.** `ordinaryHasProperty` (`src/ir/program/dynamic-object-statics.ts`) hands the well-known symbol
   the site spells to the existing `accessSymbolKey`, and a string key that is missing asks the same walk a computed
   key does, so only a built-in that leaves out that property aborts.

Acceptance criteria

- Correct: every test program agrees with node, or stops at a named refusal. No neighbouring file loses its pass.
- The ordinary pipeline's bytes do not change.
- Code quality: no second copy of a write predicate; no new module for a single branch; no function over budget.

## Result

Runs of 2026-12-23 on this branch (base main 4d55a254a3), `TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`:

- Target files: 14 of 29 pass, 12 before. New: `assignment/target-cover-id`, `harness/nans`.
- Neighbours: 209 of 209 files that passed on 2026-12-21 still pass. The sample was drawn from files with parenthesized
  targets, `arguments`, `with`, `+`, `Number` predicates, shadowed built-ins and `in` with a symbol.
- Ordinary pipeline: the bytes of 326 sources, `gc` and `standalone`, equal the base's.

Seven files pass their first refusal and stop at the next one:

| Files | Next stop |
| --- | --- |
| `S13.2.2_A18_T1`, `_T2` | `this.b` asks the global object for a property the realm does not model |
| `harness/assert-throws-custom-typeerror` | an unsupported value in the call of a built-in through the realm |
| `addition/S11.6.1_A3.2_T1.2` | `toString` of a function: its source text (PR 8394) |
| `harness/deepEqual-array`, `-deep`, `-mapset` | the captured `usage` binding, as `deepEqual-object` (PR 8532) |

Two pins of a refusal now compare with node: `(arguments) = 1` in `issue-8269`, and `"get" in d` beside a collection in
`issue-7933`, which main changed the same way (#8574).

**Block function named `arguments`: tried and taken out.** Letting a function that owns an arguments object bind its
parameters alone in `scopeNames` answers the rule Test262 asserts (V8 differs). But the ordinary pipeline asks the same
analysis for its parameter types (`parameterIsWritten`), so its standalone bytes changed for such a function
(309,663 to 304,330 bytes for one program). It needs a decision that this may change.

**Wrong answer on main, not touched:** `function f(){ function arguments(){return 1} { function arguments(){return 2} }
return arguments() }` answers 1 on the Prepared path; node answers 2.
