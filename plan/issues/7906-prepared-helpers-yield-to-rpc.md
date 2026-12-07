---
id: 7906
title: "Prepared test helpers compile without yielding to vitest's RPC: the 7372 Annex B file exits 1 on Node 25"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: tests
goal: ir-full-coverage
sprint: current
related: [7901, 7518, 7372]
---

# #7906 — The Prepared test helpers must yield to vitest's RPC before compiling

## Problem

On Node 25, `tests/issue-7372-annexb-script-block-functions.test.ts` passes every test but exits 1. Vitest reports an
unhandled `[vitest-worker]: Timeout calling "onTaskUpdate"`. The root-suite detector then counts the run as an
unattributed error, and #7518 bisection spends up to 15 minutes re-running it (found under #7901).

A Prepared compile blocks the worker for seconds. `yieldToRpc` (`tests/helpers/prepared-node-agreement.ts`) exists for
exactly this: it lets vitest's pending RPC reply be read before the compile starts.

- Three helpers in `prepared-node-agreement.ts` already called it by hand before `compile`.
- `refusal()` in the same file did not.
- `runPreparedScript` and `preparedScriptRefusal` in `tests/helpers/prepared-script-run.ts` did not either.

## Measurements

Local runs, 4 cores, main `59194d0e`, 2026-12-07:

| file | Node | base | head |
|---|---|---|---|
| issue-7372-annexb-script-block-functions | 25.9.0 | exit 1, `onTaskUpdate` timeout (2 of 2 runs) | exit 0, 31/31 |
| issue-7372-annexb-script-block-functions | 22.23.5 | exit 0 | not run |

The base runs were on the tree of #7950 (`942f9d4b`), which has the same helpers.

## Implementation Plan

Test helpers only; no `src/` change.

- New `tests/helpers/prepared-compile-after-rpc.ts`:
  - holds `yieldToRpc`, moved from `prepared-node-agreement.ts`, which re-exports it for the test files that use it;
  - adds `compileAfterRpc` and `compileMultiAfterRpc`, the Prepared entry's two compiles, each after the yield;
  - imports no vitest, so `scripts/prepared-byte-identity.mts` can still load the helpers.
- `prepared-node-agreement.ts`:
  - `runPrepared`, `abortsAtRunTime` and `abortBodies` lose their hand-written yield;
  - `refusal` gains one.
- `prepared-script-run.ts` (`runPreparedScript`, `preparedScriptRefusal`) and `prepared-proving-programs.ts`
  (`provingOutcome`) compile through the new module. Before, neither file yielded at all.
- `tests/issue-7906-prepared-helpers-yield-to-rpc.test.ts` pins that no other file in `tests/helpers/` imports the
  entry's `compile` or `compileMulti`. It fails on base.
- **Code quality:** one parameterised wrapper replaces three hand-written yields and closes five missing ones.

## Not done here

35 of the 40 `await yieldToRpc()` calls in test files are directly followed by a `compile(`. Moving those onto
`compileAfterRpc` touches about 26 files in other lanes. That is a separate cleanup.

## Result

- Node 25.9.0: issue-7372-annexb-script-block-functions exits 0, 31/31.
- Node 22.23.5, all passing (173/173):
  - the users of the changed helpers: issue-7380-prepared-production-setting, issue-7746, issue-7375, and six
    `refusal`/`abortBodies` users;
  - the pin test.
- `scripts/prepared-byte-identity.mts --from 0 --to 3` prints the same lines on head and base.
- `issue-7372-nested-script-var` fails one row ("refuses a for-in head var over an array by name") on main without
  this change as well, so it is not caused here.
