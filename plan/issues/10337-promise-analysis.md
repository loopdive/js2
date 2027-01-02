---
id: 10337
title: "Terminate recursive promise analysis for async exports"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: correctness
parent: 10339
related: [8932, 9611, 9849]
assignee: "ttraenkler/codex-async"
---

# Terminate recursive promise analysis for async exports

## Problem

The review of `d06378f37a` on 28 December 2026 found that compiling
`export async function echo(x) { return x }` with the default value bridge
overflows the compiler's stack on both standalone and linear. Adding
`x: string` and `Promise<string>` does not prevent it. The test for rejected
bridge values also stops before instantiation.

## Implementation Plan

- Reproduce the JavaScript and TypeScript exports and the existing case in
  `tests/issue-8932-value-bridge.test.ts`. Check a constant return, a real
  promise, a user-defined thenable, and rejection independently.
- Trace `ProgramFlow.settled`, `#settledBy` and `BuiltIns.settlers` under
  `src/ir/analysis/object-flow/`. Resolve recursive visits to the same
  abstract receiver and contextual settlement site using the existing
  growing result cell and dependency tracking. Retain the open part and
  the identities of other possible results.
- Keep the scheduling decision local to the settlement operation, factor
  out the per-value logic, and leave the general call budget and emitted
  promise machinery unchanged.
- Verify runtime values on both backends and compare the emitted output
  and compilation cost of successful controls before and after the change.

## Result

The resolver passed to a `then` method can itself be one of the methods
the analysis finds. The active call now owns the pair of contextual
settlement cell and abstract receiver. A recursive visit reads the same
cell and keeps all ordinary and open alternatives. Growth of the cell
makes dependent code due again. The active pair is removed on return
or throw.

On `ea111ca3a8317f` with Node 25.9.0, all four combinations of JS or TS
and standalone or linear failed with a stack overflow. With this fix
all four return the supplied string. The ten successful controls
(constant, awaited promise, thenable, rejection, synchronous arithmetic
on each backend) kept their exact Wasm bytes and results. Local compilation
time for those ten cases totalled 51.54 s before and 23.16 s after in
single passes on a shared machine. Load varied between the runs.
