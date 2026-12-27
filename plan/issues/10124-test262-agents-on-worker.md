---
id: 10124
title: "test262's agents on js2's own Worker"
status: ready
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: hard
task_type: feature
area: ir
goal: test262-conformance
sprint: current
parent: 10121
depends_on: [10123]
---

# test262's agents on js2's own Worker

## Implementation Plan

- `$262.agent` for js2 as a text in front of the test, like the ones Node and d8 have, written over `Worker` (#10123).
  The test itself is not changed.
- The runtimes page uses it for the three js2 entries. js2's own CI follows, and then `tests/test262-agent-programs.ts` and
  `tests/test262-agent-runtime.js`, which run agents as generators in one program, can go.

Acceptance: the 109 files of `built-ins/Atomics/{notify,wait,waitAsync}` that start agents pass on the three targets.

Depends on #10123.
