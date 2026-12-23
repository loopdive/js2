---
id: 8492
title: "Prepared IR path: an object literal is the dynamic value from where it is made"
status: done
assignee: ttraenkler/session-e
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [7128, 7354, 8341, 8415, 8463]
---

# #8492 — an object literal is the dynamic value from where it is made

## Problem

On the Prepared path each of these functions aborts when it is called (main `b8631823f1`, 2026-12-22):

| Function                                                    | Refusal                                            |
| ----------------------------------------------------------- | -------------------------------------------------- |
| `const p = { a: 1 }; return call((x) => p[x]);`             | box of a non-primitive value                       |
| `const v = {}; const t = { then(r) { r(v); } };`            | `coerce.to_externref` of a value of type externref |
| `const v = {}; return typeof v;`                            | typeof of non-static IrType (externref)            |
| `const v = {}; const g = () => (v ? 1 : 2);`                | ternary condition must be bool                     |
| `const v = { a: 1 }; const g = () => { const { a } = v; };` | object destructuring source must be IrType.object  |

`lowerObjectLiteral` answers a plain externref whose kind only the instruction that creates the object shows
(`carrierKindOf`). A closure's captured field, a conditional or a reassigned slot has no such instruction. A `var` holds
the dynamic value and works, and so does an array literal, which is typed as the dynamic value from the start.

Found with #8415 (six `Array.fromAsync` files) and with the Temporal lane (`temporalHelpers.js`).

## Implementation Plan

1. `lowerObjectLiteral` (`src/ir/from-ast.ts`) boxes the object the Prepared path makes with the Object tag, as an array
   literal's already is. The four places that made up for the missing kind go: the boxer's arm, the condition's, and the two
   of the binary operators.
2. The typed read of a known object's property (`lowerPreparedOrdinaryPropertyRead`) takes the object off the carrier
   instead of refusing. Its plan proves the object, so the read itself stays typed. What reaches a typed slot was not
   told: `n = o.x` with `var n = 0`, and in TypeScript every number slot, result and argument, aborted until #8668.

**Quality criterion:** the kind is stated once, where the value is made; `from-ast.ts` gets shorter.

**Correctness criterion:** the test file agrees with node; no program of `check:prepared-bytes` and no file of the
before/after sample changes to a worse verdict.

## Result

2026-12-22, head `52d357d6d2`, base main `b8631823f1`, one run per side (Session K):

- 520 test262 files (every 10th of `language/expressions/object`, `language/expressions/assignment`, `built-ins/Object`,
  `language/statements/for-in`): 437 pass before, 438 after, none lost.
- 16 neighbouring root test files: the same result per test on both sides; four outdated expectations fail on both (#8544).
- `scripts/prepared-byte-identity.mts`: 805 programs, no difference. Only 7 of them hold an object literal.

## Left

- `Object.create(null)` has the same gap where the front end proves `Object` unchanged; #8463 gives it a kind.
- `o = { a: n }` with an untyped `n`, where `o` was first given `{ a: 1 }`, is refused ("a dynamic value flows into number
  without a conversion"), for a `var` too. That is the check of the property's inferred type, not the object's kind.
