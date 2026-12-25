---
id: 9321
title: "Prepared IR path: a program with more than 2^24 nodes stops the compiler with RangeError: Set maximum size exceeded"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [1058, 7704, 8538, 9296]
assignee: "ttraenkler/typescript-compile"
---
# #9321 — more nodes than a Set holds

## Problem

The whole compiler of TypeScript 5.9.3 (136,500 lines, `scripts/typescript-compiler`, #9296) stops after 14 minutes:

```
RangeError: Set maximum size exceeded
    at freeze (src/ir/program/data.ts)
    at prepareTypedIrProgram
```

`freezePreparedIrRuntimeValue` puts every node it froze in one `Set`, so as not to walk a shared node again. V8's `Set`
holds 2^24 entries. TypeScript's scanner alone (6,251 lines) has 1,566,965 nodes.

## Implementation Plan

A second visit of a frozen node changes nothing, and `active` guards against cycles, so the set only saves time. In
`src/ir/program/data.ts` it is emptied when it holds 2^20 nodes. No new structure and no change for the callers.

Acceptance: more than 2^20 nodes are all frozen; the module's bytes and the time of the walk stay the same.

## Result

- Test: `tests/issue-9321-freeze-many-nodes.test.ts`.
- The scanner above, limits 2^20 and 2^24 beside each other: 1,497 and 1,515 ms for the walk, identical modules.
