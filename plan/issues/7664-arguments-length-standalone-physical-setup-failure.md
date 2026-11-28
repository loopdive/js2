---
id: 7664
title: "Prepared path: `arguments.length` on standalone fails in physical setup instead of a named select refusal (after #7562)"
status: ready
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7562, 7354, 7350]
---

# #7664 — `arguments.length` on standalone fails in physical setup instead of a named refusal

## Problem

Reported by the #7350 B3e lane on 2026-11-28 while it re-pinned two root tests
(`tests/issue-7354-fa*`, `tests/issue-7354-p*`) to #7562's refusals. **Not yet
reproduced by the lead; reproduce first.**

On main after #7562 (`44630bf3f6`, "one scope-correct answer for a function's
own arguments object"), this program on `--target standalone`, Prepared path:

```js
function f(v) { return arguments.length }
```

stops in physical setup with "cannot be materialized" (4 gaps). It does not
stop at a named refusal at select time. The re-pinned refusal text in `-p` is
"intrinsic callable js.closure.arguments-length needs runtime function
materialization".

Why this matters: the IR rule is "refuse at select, never claim then
withdraw". A unit that passes selection and fails in physical setup has been
claimed and then withdrawn.

## Acceptance

- Reproduce on current main and record the exact gap list and the head.
- Either the shape lowers and gives node's answer (1 for `f(1)`), or it is
  refused by name at select, with no physical-setup failure.
- A pin test covers `arguments.length` in a plain function on standalone.
