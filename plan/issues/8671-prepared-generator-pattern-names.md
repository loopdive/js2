---
id: 8671
title: "Prepared IR path: an array pattern in a generator body crashes the compiler (missing-value-definition)"
status: done
assignee: ttraenkler/session-m
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: generators
goal: spec-completeness
related: [8109, 8137, 8595]
---

# #8671 — an array pattern in a generator body crashes the compiler

## Problem

`function* g(u) { const [x, y] = u; yield x + y; }` does not compile on the Prepared path of main `1d40c418b2`:
`missing-value-definition: value N is live into the entry state`. A single name, a `let` and a rest element crash too.
Found by the review of #8595.

## Cause

An array pattern binds its names inside the `try` that closes its iterator (`iterateDynamic`, #8109), as SSA locals. The
state graph of a generator body (#8137) joins every way out of that `try` in its `finally`, also the ones on which a name
was never bound. A read after the pattern is therefore not dominated by the definition, and the value counts as live from
the entry. An ordinary function has no such join: its `try` stays one instruction.

## Implementation Plan

- `boundPastIteration` (`src/ir/dynamic/dynamic-binding-pattern.ts`) wraps the one place a pattern iterates: at the end of
  the iteration each local it bound is written to a slot, and after the join the name is one read of that slot. The state
  graph carries slots across joins already, and `declareDynamicSlot` declares them. Per array pattern, not per whole
  pattern: a later property of an outer object pattern reads the names of an inner array pattern. During the pattern a
  name stays the local it was bound as, so a closure in a default captures it (`const [x, f = () => x] = o`).
- The pattern's host is the function's context (`src/ir/from-ast.ts`), which has the scope and the function kind.
- Only generator bodies change; the output of every other program stays the same.

**Acceptance:** `tests/issue-8671-ir-generator-pattern-names.test.ts` answers as node does; no other output changes.
**Quality:** no second slot mechanism, no change to the state graph, no growth of `from-ast.ts`.
