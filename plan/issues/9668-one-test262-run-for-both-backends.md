---
id: 9668
title: "One test262 run measures WasmGC and linear memory, with each program prepared once"
status: done
created: 2026-12-26
completed: 2026-12-26
assignee: ttraenkler/session-failure-causes
priority: high
feasibility: hard
task_type: infrastructure
area: ci
goal: ci-hardening
related: [9211, 9667, 9061]
---

# #9668 — One test262 run for both backends

## Problem

The full IR measurement runs every two hours for WasmGC and once a day for linear memory. Both parse, check and lower
the same 53,575 files to the same IR, and only the last step differs. So the figures of linear memory are up to a day
old, and a full measurement of both costs two full runs. The project lead asked for one run with a shared IR and only
the lowering done twice (2026-12-26).

## Implementation Plan

Measured on main 03f906aeda (2026-12-26): the physical module before the lowering is the same for both backends except
`__str_concat`. On WasmGC its body grows a text in place, and linear memory needs the copying one.

- **Compiler.** `fillNativeStringOutputResources` always emits the growing body and records what the copying one is
  (`WasmModule.copyingConcat`). The lowering for linear memory puts that in. So the emitted module no longer depends on
  the backend, and `runPreparedIrPipelinePresentation` finalizes the same module a second time where the caller asks for
  `besideLinear`. This removes the `backend` option of `planNativeStringValues`.
- **Entry.** `linearResult(result)` of `src/test262/test262-prepared-entry.ts` answers what a compile with
  `target: "linear"` would. It is undefined where such a compile could go another way: a program that does not compile,
  one on a compiled library, and one whose next step depends on whether it started while compiling.
- **Pool.** `CompilerPool.runTestBesideLinear` starts two jobs. The second goes to the process of the first, right
  behind it, and takes the program from there. Each has its own time limit, result and retry. After a crash or a time
  limit the second one compiles for itself.
- **Runner.** `tests/test262-shared.ts` gets lanes. Each has its own rows, retry budgets and completion manifest. The
  recorder moves to `tests/test262-recorder.ts`, and the options that three calls repeated become `workerOptions`.
- **Workflow.** `linear_memory` replaces `measurement_target`. The shards upload the rows of both lanes, and the merge
  job is a matrix over them. The job for WasmGC keeps its name, by which the site finds a finished measurement.
- **Site.** `scripts/test262-ir-site-refresh.mjs` measures both every two hours with one dispatch, so the lanes of #9211
  and their run title are gone.

Acceptance:

- `linearResult` is equal to a separate compile for linear memory, in every field.
- The runner's rows are the same as those of two separate runs, except for times.
- The queue's run and the daily run keep their plan.
- Quality: no second copy of the runner per target, no backend switch in the emission of texts.

## Result

- 6 files compiled for each target before and after: the same bytes. 11 files compiled beside each other: the same
  bytes and metadata as two compiles (`tests/issue-9668-both-backends-at-once.test.ts` keeps this).
- The runner over 53 tests (one machine, four processes, 2026-12-26): the same rows and Prepared reports, with the hash
  of each binary. The compile time is 313 s instead of 254 s and 279 s, so 41 % less.
- A program on the compiled Temporal and Intl library (#9413, #9390) is compiled for linear memory from the library's
  text, as before.
