---
id: 9119
title: "Prepared IR path: a parameter's default in a function that has a contextual type"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7667, 7928, 9113]
assignee: "ttraenkler/npm-corpus"
---

# A default flows into its own parameter

minimatch (eslint loads it) holds `Object.assign((t, r, i = {}) => n(t, r, merge(e, i)), { … })`. It refused: "a dynamic
value flows into {} | undefined without a conversion (Parameter)" (measured with eslint, 2026-12-24).

The flow rule checks a dynamic value wherever the checker has a contextual type for it. An unannotated parameter's
default has none, except where the function stands in a typed place, as `Object.assign`'s target does. The parameter
itself holds the dynamic value either way, so nothing needs a conversion.

## Implementation Plan

- `src/ir/dynamic/source-dynamic-contracts.ts`, `landsInCarrier`: a parameter's default lands where the parameter does,
  so the parameter answers (`carries`, the question the arm for `=` asks of its left side).

Acceptance: `tests/issue-9119-default-in-typed-context.test.ts` agrees with Node.

## Result

As planned.
