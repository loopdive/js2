---
id: 8468
title: "Prepared IR path: a conditional whose arms have different types"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: backlog
related: [8434]
---

# #8468 — `c ? { v: 1 } : 7`

## Problem

from-ast lowers both arms and refuses them if their IR types differ ("ternary branches have different types"). The
program compiles and the function aborts when it is called. On main `c95e8af6e9` two relatives stop elsewhere:

- `function f(c) { return c ? 1 : "a"; }` is refused: "function f returns 1 | "a", which has no Prepared result contract".
- `(c ? 0 : null) ?? { v: 1 }` aborts: "'??' on non-reference lhs (dynamic)".

`c ? "a" : null` and `c && { v: 1 }` work. #8434 covers arms that are both objects.

## Implementation Plan

Where the arms' types differ, the conditional's type is the dynamic value: lower each arm with that as its expected
type, so the box is the one a store or a return takes. `??` asks the same question; use one helper for both.
Count the files on current main first.

**Code quality.** One helper for the join of two values; no box at the conditional itself.

## Acceptance criteria

- `c ? { v: 1 } : 7`, `c ? 1 : { v: 1 }`, `c ? "a" : null`, and the same nested, agree with node.
- A conditional over two numbers keeps its bytes.
