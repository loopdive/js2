---
id: 9257
title: "Timers and performance.now in real time outside WASI on the IR path"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: feature
area: runtime
goal: ir-full-coverage
related: [8917, 9157, 9168, 9195, 9250]
---

# #9257: Timers and performance.now in real time outside WASI on the IR path

## Problem

Outside WASI a program on the IR path has no real time (2026-12-25, head of PR 9127). A timer of the start fires at once in
virtual time, one that an exported function starts never fires, and `queueMicrotask`, `setImmediate` and
`performance` are missing. So `compile()` sends every program with a timer to the direct path.

## Implementation Plan

A program cannot block its host, so it has to return and be entered again.

- **Contract** (`src/shared/contracts/host-time.ts`): `AGENT_REST(recorded, deadline)` is what an agent asks that has
  nothing to run until `deadline`; `AGENT_WAIT` stays for a blocking `Atomics.wait`. Closed programs and WASI answer both
  alike.
- **Two entries** (`dynamic-agent-waiters.ts`, fact `yieldsToHost` of `ProgramObjects`). `__js2b_run_jobs` ends an exported
  call: it runs promise jobs only and tells the host the earliest deadline, or to come back at once if a rejection may
  need a report. `__js2b_resume` is the host's: it runs the timers that were due when it began, throws one unhandled
  rejection at most, and tells the next deadline. So no timer runs inside a call it has nothing to do with, and a
  program that is always behind still lets its host run.
- **Host services** (`runtime/platform/embedder/host-services.ts`): rows for `AGENT_NOW`, `AGENT_WAIT` and `AGENT_REST` over
  two imports, `__monotonic_now` and `__wake_after`. A row may ask several functions of the host now.
- **Start in the compiler**: the agent's time begins with the program, so a start with timers runs in the compiler as one
  that took no time. The instance's start reads the clock and enters the program once, which hands its next deadline over.
  A start that fails asks for nothing.
- **Exports**: `src/value-bridge-handles.ts` writes both. The entry with the value bridge gets them; without a bridge the
  program itself does, so that a module may still await at its top level.
- **JavaScript side** (`src/runtime/wake-host.ts`): one host timer per program. An error of a callback goes to the host, and
  the other timers go on.
- **Libraries** (`src/stdlib/timers`): `queueMicrotask`, `performance`, `performance.timeOrigin`, `setImmediate`. They read
  the agent's time by the private entry `__js2wasm_agent_time`, so timers hold no `Date` any more.

Reuse and clean-up: `defineFunction` and `START_UP` move from the WASI command to `host-functions.ts`; the page's and the
wake-up's import share `embedder-hosts.ts` instead of growing `runtime.ts`; the registry's one-function capabilities share
`f64Service`.

Acceptance:

- `tests/issue-9257-timers-of-the-embedder.test.ts` passes with the test's own clock, on both backends where they take the program.
- A program with timers, `queueMicrotask` or `performance` has no `irPathLacks` for it.
- A program without waiters keeps its bytes.
- Code quality: no function of the host is asked in two places; no sibling row differs in shape.

## Result

