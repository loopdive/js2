---
id: 8468
title: "Logical assignment (`&&=`, `||=`, `??=`) on the Prepared path"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, codegen
language_feature: logical-assignment-operators
goal: ir-full-coverage
es_edition: ES2021
depends_on: [8384]
related: [8466, 8521, 7014]
---

# #8468 — Logical assignment on the Prepared path

## Problem

133 test262 files name `&&=`, `||=` or `??=` in their source or are listed under `logical-assignment-operators`. On main `e5731fa4c2` with
PR 8478 merged none of them passes: the selector and the builder take no logical assignment ("binary operator '??=' is
capability-deferred", "unsupported body ExpressionStatement shape").

§13.15.2: evaluate the left side to a reference, "Let lVal be ? GetValue(lRef)", return lVal where it decides; only then the right side
(NamedEvaluation for an anonymous function where the left side is an identifier) and "Perform ? PutValue(lRef, rVal)".

## Implementation Plan

1. **One operator rule.** The body of #8384's `lowerShortCircuit` moves to `src/ir/control-flow/logical-select.ts` as `selectShortCircuit`: the
   left value, a right side that is lowered only in its arm, and what it needs of from-ast as `ShortCircuitHost`. `a ?? b` and `a ??= b` differ in
   the arm alone.
2. **The write targets of the compound path.** An identifier (`lowerLogicalIdentifierAssignment`): its read, then in the arm the plain assignment
   `lowerIdentifierAssignment`, so every home of a name is that one's. A member, a script property, a mapped parameter and a name in a `with` record:
   `lowerCarrierCompound`, whose `CarrierReference` evaluates its object and key once.
3. **Names.** `functionInstanceName` (`src/shared/named-evaluation.ts`) names the function also for a logical assignment. The refusal of `.name` on
   such a target (#7014, `logical-assignment-name-targets.ts`) has then no reason and goes.
4. **Contracts.** A value assigned logically lands in its target's carrier as one assigned by `=` (`storesRightOperand`).
5. **Targets in parentheses.** `(p) += 1` and `(p) ??= 1` threw out of `compile()`: the scans that ask which names a program writes compared
   `node.left` itself. `assignedIdentifier` and `directlyWrittenIdentifier` (`src/shared/binding-writes.ts`) answer that for all of them.

**Code quality.** No second lowering of the short-circuiting operators and no list of target kinds beside the compound path's;
`irOperandFamily` moves out of `from-ast.ts`, which shrinks.

## Acceptance criteria

- Parameters, captured variables, script variables, members, computed members, `with` records and `arguments` agree with node: one evaluation of the
  reference, one Get, no Set where the left side decides.
- An undeclared name is a ReferenceError at the read. A `const` throws its TypeError
  on the writing path only.
- A target in parentheses behaves as one without them, for every assignment operator and update.
- `super` members, private names, `Map` storage and a `let` whose stores change its type stay refused as they are for `=` and `+=`.
- No pass lost; the control files keep their bytes.

## Result

2026-12-22, `prepared-census.mts --harness real`. The 133 files before: main `e5731fa4c2` with PR 8478 (`4573084712`) merged; after:
main `4d55a254a3` with this change (2026-12-23).

| Files | Before | After |
|---|---|---|
| 133 files with a logical assignment, 32 of them negative tests the census skips, so 101 | 0 pass | 56 pass |
| 707 control programs over all editions, on main `059edb3e54`; 118 of them again on `4d55a254a3` | | the same binaries |

First cause of the 45 that remain:

| Files | Cause |
|---|---|
| 21 | private names and accessors of a class |
| 12 | a class field with a computed key |
| 4 | BigInt literals |
| 3 | `base[prop()]` of `null` or `undefined`: a computed access of a nullish base is the bare run-time abort, for `+=` too |
| 2 | `[[IsHTMLDDA]]` |
| 1 | a block-scoped `let f = function () { … f … }` read inside its own initializer |
| 1 | a class in a block |
| 1 | an unknown class `PropertyKey` in the shell functions of `staging/sm` |

**Limits.**

- `let c; c ||= () => 1` is refused, as `let c; c = () => 1` is.
- An object as a key converts twice (`o[k] ??= v`), as for `o[k] += v`; the specification asks for once: #8577.
- `(p, a = (p ??= 3))` in a parameter list throws out of `compile()`, as `(p, a = (p = 3))` does: #8521.
- `for ((p) in o)` ends at the named run-time abort "for-in head is not an identifier", as any head that is no plain name.
