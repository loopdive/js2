---
id: 9225
title: "test262: Atomics.wait throws where the agent may not block (CanBlockIsFalse)"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
horizon: xs
sprint: current
task_type: implementation
area: ir
language_feature: atomics
goal: ir-full-coverage
related: [4365, 8846, 9146]
depends_on: []
---

# #9225 -- Atomics.wait where the agent may not block

## Problem

`built-ins/Atomics/wait/cannot-suspend-throws.js` and its BigInt twin carry the flag `CanBlockIsFalse`: the host must run
them on an agent whose [[CanBlock]] is false, where `Atomics.wait` throws a TypeError once its arguments are valid
(§25.4.3.14 DoWait). js2's runner ignores the flag and the agent may always block, so both fail (measured on main
28c6ba0ef8, 2026-12-25).

## Implementation Plan

- `AGENT_ENTRIES` gets `cannotBlock`: a program that names `__js2wasm_agent_cannot_block` is such an agent. It is a fact
  of the program (`ProgramObjects.cannotBlock`), beside `schedulesAgents`, so there is no state at run time and no other
  program changes.
- `WaitMode` of `dynamic-atomics.ts` gets `admit`: `wait` throws there, `waitAsync` never does.
- The harness assembly calls the entry for the flag; a host without it ignores the call.

Acceptance: both files pass; the 7 files with `CanBlockIsTrue` keep their verdicts; other programs compile to the same
bytes; the entry reuses the survey, legalization and lowering of the agents' other entries, with no second flag scan.

## Result

Measured 2026-12-25 on main d84a5d1e52 with this change, IR path, standalone:

- Both files pass, and so do the 7 files with `CanBlockIsTrue`.
- The 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes as on main.
- `tests/issue-9225.test.ts` pins what is checked before the TypeError and that `waitAsync` and `notify` go on.
