---
id: 9503
title: "hideTime: a program that cannot measure how long its own code runs"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: feature
area: runtime
language_feature: date
goal: platform
related: [8920, 9195, 9257]
---

# #9503 — `hideTime`: a program that cannot measure how long its own code runs

## Problem

An embedder that runs somebody else's code compiled by js2 gives it clocks (`env.__date_now`, `env.__monotonic_now`, WASI's
`clock_time_get`). With them the code can measure its own memory accesses, which Spectre attacks need. Coarser clocks do not
help: the code repeats what it measures until the difference shows.

Project-lead decision (2026-12-25): an option that lets the clock stand still during computation and forbids shared memory,
as Cloudflare Workers do. It is described as what it is: harder, not impossible.

## Implementation Plan

- Option `hideTime` (`--hide-time`), IR path only; `ir: false` is an error, as its clocks run.
- A program asks for the time through four runtime functions only (`src/shared/contracts/host-time.ts`), so their bodies
  are the one place to change. `src/runtime/platform/still-time.ts` has the still clock for both environments;
  `embedder/host-services.ts` and `wasi/command-module.ts` give the program its bodies in place of the running clock's.
- The clock moves to a wait's deadline and, at each call of an exported function, before any code of the
  program runs, to the host's time. Not after
  synchronous input or output, and not when the bridge reads a result: reading runs getters, and a promise in the result
  brings another reading, so a program could drive that clock itself.
- Whatever else the program imports from its host (today: the page) is an error in `ir-option/compile.ts`.
- Shared memory: js2's modules have one thread and declare no shared memory, so there is nothing to remove. Deleting the
  global `SharedArrayBuffer`, whose memory is the program's own, would cost 5 to 44 KB per program and protect nothing.
- Quality: one still clock for both environments, no second mechanism for host services. The wrapper of an export and the
  search for a module's global, which two files had or would have had, are in `platform/host-functions.ts`.

## Result

- `tests/issue-9503-hidden-time.test.ts`: clocks, timers and output on WasmGC and linear memory, for an embedder and for WASI,
  on a host whose clock jumps by a second with every look.
- Without the option nothing changes: 4 programs on 4 targets each compile to the same bytes as before (2026-12-25, base
  c0e187a7c3).
- Limits for users: `docs/untrusted-code.md`.

## Review

An agent with fresh context reviewed the diff and the plan (2026-12-25). Fixed, each with a test unless noted:

- The host's clock was read at the program's first question in a call, which may come after its work, so it saw how long that
  took. It is now read on entry.
- `setImmediate` in a loop, and a command that listens to its input, kept the clock from ever reaching a timer. A wait now takes
  a fixed least time, and the time limit of `poll_oneoff` counts.
- A host that kept calling while its clock stood still put off a pending timer again and again. The host is now asked only
  for a new time.
- `Service` had an optional parameter for four of its users, now gone (no test).

Left as it is:

- `Atomics.waitAsync` with more than 24.8 days ends at 24.8 days, where a host's timer ends. Nobody waits that long.
- An export of the program whose name begins with `__` does not move the clock for an embedder. Such names are the compiler's,
  and some of them the program can make its host call. A clock that stands still is the safe side.
- WASI has its own wrapper of an export, which also hands over the output; a second one around it would cost each call.
