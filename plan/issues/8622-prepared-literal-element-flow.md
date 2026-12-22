---
id: 8622
title: "Prepared IR path: what types a literal's element or property is the place the literal flows into"
status: done
assignee: ttraenkler/session-m
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: object-and-array-literals
goal: ir-full-coverage
sprint: current
related: [7354, 7928, 7961, 8316, 8401]
---

# #8622 — a dynamic element or property of a literal

## Problem

On the standalone Prepared path `new Proxy([O.n], {})` refuses: "a dynamic value flows into null without a conversion
(ArrayLiteralExpression)". The checker gives the element the type it inferred for the literal, and the flow rule
(`refuseImplicitDynamicFlows`, `src/ir/dynamic/source-dynamic-contracts.ts`) takes that for a typed place. It is none:
the literal is the realm's array or object, which holds carriers.

The rule already knew this in three places, each with its own climb through literals: an argument of a dispatcher call
(`carrierArgument`, with a second case for a destructured parameter), a value a binding pattern reads
(`destructuredValue`), and a function stored in a property (#8316). Every other place refused.

## Implementation Plan

One module, `src/ir/dynamic/source-dynamic-contracts.ts`; no new helper.

- `passedOn` (the value is its parent's, so the parent's flow counts) also answers for an element of an array literal
  and a property of an object literal. The literal is itself a value the rule visits, and `carries` answers yes for
  every array or object literal, so its own flow is always checked: against an annotation it refuses as before.
- What that makes redundant goes: both climbing loops, the destructured-parameter case of `carrierArgument` (the
  literal is an argument, which `landsInCarrier` already checks against the parameter's contract), the #8316 branch and
  the property-name exemption.
- A default in a shorthand pattern property (`({ t = v } = o)`) is not the literal's value and stays checked.

**Not here:** the operand of an `await` is the same kind of value, but no dynamic async function is claimed on main
until PR 8401 lands. It is one more line in `passedOn`, then with a test.

### Acceptance criteria

1. The programs in `tests/issue-8622-ir-literal-element-flow.test.ts` answer as node does.
2. A dynamic value in a literal that flows into a TypeScript annotation, assertion or `satisfies` still refuses.
3. Quality: fewer rules than before. No climb through literals is left in the module, and it gets shorter.

## Result (2026-12-22, base main `94e3b03b71`)

- The module is 36 lines shorter.
- Four of the five new programs refuse on main and pass here; the fifth (destructuring) guards the removed branches.
  The refusal texts of the annotated programs are the same on both sides.
- 17 neighbouring test files, 392 tests: 385 pass. The other 7 (`7354-u-abort-bodies` 3, `7354-u-prelude` 2,
  `7580-object-statics` 2) fail on unchanged main too.
- On a local tree of main plus the open ES2026 pull requests, with the `await` line added, two more ES2026 files pass:
  `Array/fromAsync/this-constructor-with-readonly-elements` and `this-non-constructor`. `this-constructor` and
  `this-constructor-operations` get past this refusal to other ones.
