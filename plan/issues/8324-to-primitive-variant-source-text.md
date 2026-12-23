---
id: 8324
title: "IR ToPrimitive variants: separate a function's source-text answer from the hint"
status: ready
created: 2026-12-21
updated: 2026-12-21
priority: low
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [8297, 7777]
---

# #8324 — a function's source text is the consumer's concern, not the hint's

## Problem

A ToPrimitive variant (`to-primitive-variants.ts`) is a receiver and a hint. For a function receiver, the variant also
decides what the closure's missing source text answers (`conversionBuilders`' `sourceText`): NaN under `number`
(right for ToNumber, which reads any source text as NaN), a run-time abort under `string` and `default`. That couples
two things:

- IsLessThan asks for hint `number` but may order a function's text against a string, so it must take the `default`
  variant to avoid a wrong NaN (`RELATIONAL_HINTS` in `dynamic-comparisons.ts`); a function with its own
  `@@toPrimitive` then observes `default` instead of `number`.
- `new Date(fn)` asks for `default` but reads the text only to parse it, which never succeeds, so it takes the
  `number` variant where no `@@toPrimitive` exists and keeps the abort where one may (`valueTime` in
  `dynamic-date.ts`).

#8297 made the choice explicit (`PrimitiveHints`, review finding Q5 on PR #8379) instead of an override hidden in
`primitiveOf`, but the variant still conflates the two.

## Implementation Plan

To be written before code: give the function variants a second axis, what the site reads the source text as (`text`,
an abort until the closure carries it, or `number`, NaN), chosen by the consumer, so the hint a custom method observes
is always the spec's. Measure the number of variant functions a program holds before and after (the variants are
shared per program, #7777). Code-quality criterion: `PrimitiveHints` collapses to the spec hint plus the consumer's
reading, and no call site picks a variant by a hint it does not mean.
