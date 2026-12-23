---
id: 8627
title: "IR path: a local created as a number is refused where a later store reads a member of a new object or calls a getter"
status: backlog
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
parent: 7354
related: [8049, 8391, 8508, 8585]
---

# A number slot for a local that later holds the dynamic value

## Problem

Found by the lane of issue 8585. from-ast gives the local an f64 slot and then refuses the store, so the function's body
is a run-time abort:

| Program | Refusal |
| --- | --- |
| `function f(a) { var n = 0; n += new Uint8Array(a).length; return n; }` | compound assign RHS has no numeric carrier (got dynamic) |
| `function f(a) { let n = 0; n = new Map([a]).size; return n; }` | assignment to "n" (f64) got dynamic |

Both were compiled on 2026-12-22 on commit c4a9f293 with the change of issue 8602.

## Measurement (2026-12-22, same compiler)

No test262 file is blocked by it, so it is not scheduled:

- 118 candidates were compiled with their harness files: every file that creates a `let` or `var` with a number literal and
  later stores an expression with a member read or a call into that name (a text search, without `intl402` and `staging`),
  and `Iterator/zipKeyed/basic-longest.js`. None has either refusal.
- About 2,000 other files, run for issues 8593 and 8602, have none either.

A local created with something other than a number literal is outside the text search.

## Implementation Plan

- **Where.** The `in-function` question of `src/ir/dynamic/source-dynamic-provenance.ts`, which
  `source-dynamic-locals.ts` asks for every store (`storeCarries`). It must answer "may be the dynamic value" for exactly
  the member reads and getter calls from-ast lowers to the dynamic carrier.
- **How.** Extend the existing walk over receivers. No second rule and no list of constructors.
- **Base.** After issue 8508, which changes the same question for top-level bindings.
- **Accept when** both programs agree with node, a local that only ever holds numbers keeps its f64 slot (byte comparison),
  and a typed copy cycle stays typed.
