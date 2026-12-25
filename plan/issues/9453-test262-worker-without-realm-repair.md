---
id: 9453
title: "The test262 worker repairs built-ins that no program can reach any more"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: refactor
area: ci
goal: test262-conformance
sprint: current
related: [1153, 1957, 3426, 4758, 4762, 6492, 9306]
---

# The test262 worker repairs built-ins that no program can reach any more

`scripts/test262-worker.mjs` compiles and runs one test after the other in one process. While programs ran on the
host's built-ins, a test that deleted `Array.prototype[Symbol.iterator]` broke the compiler for the next one. So the
worker put about 60 objects back before and after every test, compared all intrinsics with a snapshot, and asked for
a new process when something differed. A standalone program has its own built-ins, and the worker refuses one with host
imports before it runs.

## Implementation Plan

- Remove the repair, the comparison (`TEST262_REALM_CANARY`), the periodic restart
  (`TEST262_WORKER_RECYCLE_INTERVAL`) and the forced collection every 25 compiles; also
  `scripts/test262-own-key-order.mjs`, which nothing else uses.
- One rule stays instead: a worker that ran a program with host imports is replaced (`hostRealmReason`). Only a run
  without a target reaches it.
- Give the workers 128 MB for short-lived objects (`WORKER_SEMI_SPACE_MB` in `scripts/compiler-pool.ts`).
- `tests/issue-9453-worker-without-realm-repair.test.ts` replaces the tests of #3426, #4758 and #4762. All four files
  failed on main, because the restart they expect no longer happens.
- Left alone: `tests/test262-restore-builtins.ts`, the same repair for the runner inside vitest's own process, and the
  retry of a compile error that looks like a broken built-in (#1862).

Acceptance: the same results before and after on both compiler paths, no slower, no undefined names in the worker.

## Result

166 test262 files, many of which change built-ins; pool of 4, Node 25.9, 4-core cloud container, 2026-12-25, main
e12e5d656f. "Compile" is the sum over all files.

| | Before | After |
|---|---|---|
| IR path, wall time (two runs each) | 147 s, 143 s | 133 s, 135 s |
| IR path, compile | 507 s, 497 s | 458 s, 465 s |
| Largest worker, IR path | 956 MB | 1,059 MB |
| Lines in the worker | 3,486 | 1,924 |

- Status and error text are the same for all 166 files, on the IR path (both pairs) and on the older path.
- **All of the speed comes from the space for short-lived objects.** The repair took 0.2 s and the forced collections
  0.5 to 0.8 s of 498 s, and leaving out the collections did not change the time. The workers were warm before.
- Before the change, no worker was restarted and no built-in differed after any of these files, on either path.
