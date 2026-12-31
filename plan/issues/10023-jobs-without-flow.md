---
id: 10023
title: "Keep JavaScript job functions callable when object flow exhausts its budget"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: bugfix
area: ir
language_feature: functions, timers
goal: npm-library-support
horizon: s
sprint: current
related: [9554, 9788]
---

# Job exports after bounded flow analysis

The TypeScript 5.9.3 catalog entry on 45efe8da71a1 ran out of heap at
12288 MiB. A separate local sizing run at 16384 MiB reached emission and
rejected a call to 52546 in __start_clock with only 29839 functions.
The first Prepared checker on that exact source exhausted its two million
calls. It classified both generated job functions as exported values.
A small timer program reproduces the call into the wrong index space.

## Implementation Plan

When object flow has no answer for a file, keep the syntactic proof
that a synchronous function declaration with no value returns can only
complete normally with undefined. Preserve unknown answers for generators,
async functions, missing bodies and any explicit value return. Reuse
the return visitor that excludes nested functions. Reject a job export
of the wrong kind before it can become a call operand.

Check a real timer at the flow limit, both job exports, wrong-kind
rejection and the controls for other return forms. Validate the original
checker result separately from full package compilation. Keep the
catalog memory limit, test set and validator unchanged.

## Results

In found-types.ts the no-flow result proof excludes functions using
their own new.target (including through arrows) or materialized arguments.
Those can require hidden parameters. A review control caught a change in
the exported representation of a constructor before these exclusions.
The constructor is again exported as a global. In host-services.ts,
startBehind checks the export kind before emitting a call.

On 640cf1327728 the three regression cases failed before the change.
All 86 tests in the six focused suites passed with the final guards.
On the unchanged TypeScript 5.9.3 catalog input, a checker-only replay
using the final proof with the 45efe8da71a1 compiler recovered synchronous
() -> void signatures for both helpers. The guards changed no decisions
across 11,069 function declarations compared with the first fix.

This resolves the invalid clock call. A full package run still needs
separate validation within the standard heap limit. No full test262
run was performed locally.
