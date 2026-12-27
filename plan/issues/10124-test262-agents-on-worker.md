---
id: 10124
title: "test262's agents on js2's own Worker"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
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

- `tests/test262-agents-on-worker.mjs`: `$262.agent` for js2 as a text in front of the test, like the ones that Node and d8
  have, written over `Worker` (#10123). The test itself is not changed. An agent listens for messages to its end, so that
  one stays that waits only for a promise of `Atomics.waitAsync`.
- `tests/helpers/compile-with-agents.ts`: the test and its agents, as scripts, become WASI commands for WasmGC and linear
  memory; the latter is also what the native program is built from.
- The runtimes page uses both for the three js2 entries.
- js2's own CI keeps `tests/test262-agent-programs.ts` and `tests/test262-agent-runtime.js`, which run agents as generators
  in one program: with real threads each of these tests takes about a minute, and the merge queue would run a hundred of them.
- `tests/helpers/commands-with-threads.ts` holds what the tests of `Worker` and these have in common.

Acceptance: the 109 files of `built-ins/Atomics/{notify,wait,waitAsync}` that start agents pass on the three targets.
`tests/issue-10124-agents-on-worker.test.ts` runs two of them on each.

Depends on #10123.

## Result (2026-12-27)

All 109 files pass on WasmGC, linear memory and native, measured before the last merges of main.
