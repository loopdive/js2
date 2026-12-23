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

The rule lives in `src/ir/dynamic/source-dynamic-contracts.ts`; no new helper.

- `passedOn` (the value is its parent's, so the parent's flow counts) also answers for an element of an array literal
  and a property of an object literal. The literal is itself a value the rule visits, and `carries` answers yes for
  every array or object literal, so its own flow is always checked: against an annotation it refuses as before.
- What that makes redundant goes: both climbing loops, the destructured-parameter case of `carrierArgument` (the
  literal is an argument, which `landsInCarrier` already checks against the parameter's contract), the #8316 branch and
  the property-name exemption.
- The two exemptions the rule asks after `passedOn` lose their climbs too: `realmBuiltinOperand`
  (`src/ir/realm/realm-static-call.ts`: a descriptor field, a member of an error's options or of a handler, an element
  of a collection's iterable) and `isTypedByAssignmentPattern` (`src/ir/bindings/destructuring-pattern-shape.ts`: the
  literal a pattern reads). What is left of the second is `isAssignmentPatternPart`, which the rule asks directly.
- A default in a shorthand pattern property (`({ t = v } = o)`) is not the literal's value and stays checked.

**Not here:** the operand of an `await` is the same kind of value, but no dynamic async function is claimed on main
until PR 8401 lands. It is one more line in `passedOn`, then with a test.

### Acceptance criteria

1. The programs in `tests/issue-8622-ir-literal-element-flow.test.ts` answer as node does.
2. A dynamic value in a literal that flows into a TypeScript annotation, assertion or `satisfies` still refuses.
3. Quality: fewer rules than before. Neither the flow rule nor an exemption it asks climbs from a value to where
   its literal goes; `isAssignmentPatternPart` still climbs from a target to its pattern.

## Result (2026-12-22, base main `94e3b03b71`)

- `src/` is 82 lines shorter.
- Four of the five new programs refuse on main and pass here; the fifth (destructuring) guards the removed branches.
- Neighbouring tests: every failure (`7354-u-abort-bodies` 3, `7354-u-prelude` 2, `7580-object-statics` 2,
  `7933-prepared-keyed-collections` 1) also fails on unchanged main.
- On a local tree of main plus the open ES2026 pull requests, with the `await` line added, two more ES2026 files pass:
  `Array/fromAsync/this-constructor-with-readonly-elements` and `this-non-constructor`. `this-constructor` and
  `this-constructor-operations` get past this refusal to other ones. This change alone moves none of them: they need
  PR 8401 and PR 8509.
