---
id: 9098
title: "Node's own timers, async_hooks and stream over js2's bindings"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
depends_on: [8917]
related: [8987, 9096]
---

# #9098 — `require("timers")`, `require("async_hooks")`, `require("stream")`

## Problem

These three need each other and what Node's C++ does around a program: it wakes Node's lists of timers, runs the
callbacks of `process.nextTick` after each entry into the program and the reactions of promises after those. js2 had no
binding for any of it, so a program that requires `stream` was refused.

## Implementation Plan

The order of modules and the bindings each needs are in #9038 (the set around the event loop). Nothing of `lib/` is
rewritten.

- **js2's own function `__js2wasm_run_jobs()`**: Node's `runMicrotasks`. `private-entries.ts` holds its entry beside the
  others; `dynamic-promise-jobs.ts` answers it with `drainJobs`, the loop that ends a program. No new contract.
- **Bindings** (`scripts/node-lib/runtime/bindings/`): `timers` over js2's `setTimeout` (#8917), `task_queue` over
  `__js2wasm_run_jobs` and `Atomics.waitAsync`, `async_wrap`, `async_context_frame`, `performance`; the names that `symbols`,
  `options` and `messaging` lacked.
- **`program.mts`**: the files of `internal/per_context/` get the parameters Node gives them, which is where `DOMException`
  comes from.
- Node's file for `nextTick` replaces js2's stand-in only in a program that has `timers`. Others stay as small as they are.

**Differences from Node, all by name or documented:**

- `AsyncLocalStorage.run` and the hooks of promises throw by name: js2's reactions do not keep the frame their `then` ran
  in.
- A `nextTick` that a promise's reaction schedules runs when no reaction is left, as in Node; one of the script runs
  before the first reaction, as in Node.
- `performance.now` counts whole milliseconds. Without a host that tells the time js2's clock stands still; the timers
  then count the time they waited for as passed.
- js2 does not watch for rejections that nobody handles (#8917 says the same of `setTimeout`): `unhandledRejection` is never
  emitted, and an exception in the callback of a timer is lost.

## Acceptance criteria

- `tests/issue-8987-internal-slots-for-node-library.test.ts`: `__js2wasm_run_jobs` runs the queued jobs and those that they
  queue; from inside a job, those queued since its batch was taken; it does nothing in a program without promises.
- `tests/issue-8802-node-lib-modules.test.ts`: the order of script, callbacks and reactions; which timers a program waits
  for, also those that a callback of the queues starts, and under a clock that stands still; the stack of ids beyond Node's 16 levels.
- Programs that do not call the new function compile to the same bytes.
- Quality: the drain is the existing one; the three bindings of the event loop hold no list of timers or callbacks of
  their own.

## Results

2026-12-24, on the branch, Node 24.24's `lib/` over these bindings, run in Node: samples of timers (`unref`, `refresh`,
intervals, `timers/promises`), of `nextTick` against reactions, timers and immediates, and of streams (`pipeline`,
`Transform`, `for await`, the operators) print what Node prints. On js2 itself `timers` needs the `setTimeout` of #8917,
which is not on main yet.

The 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes with #9093, #9096 and this change.

What was tried against the compile time (#9038) and is not worth building: leaving out the functions of `lib/` that a program
cannot reach. Between 5 and 17 percent of the lines go (`path` 8, `util` 17, `assert` 4, `stream` 11), because `internal/errors`
reaches `internal/util/inspect` and most files are reached whole. The library compiled once and linked stays the way.

## Review

2026-12-24, a reviewer with fresh context, by running samples. Fixed after it: a timer started by a callback of the
queues was lost (`await` in a loop over `timers/promises`), timers under a clock that stands still, immediates without a
reference, a program's own `process.nextTick`, the async id after the script, and a second clock.
