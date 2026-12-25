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


Measured 2026-12-25 on the branch, which holds the PRs 9116, 9127 and 9119 (none of them on main yet):

- Timers, `setImmediate`, `queueMicrotask` and `performance` run on the IR path in the embedder's time. 14 tests with the
  test's own clock pass; the order of the deadlines also on linear memory, whose backend takes no async exports yet.
- A review with a fresh context compared about 45 programs with Node 25 and found nine faults, among them a program that
  never returned to its host while a timer was due, errors thrown to whoever had called the program, and an interval
  that ended with its first error. All are fixed or documented (`unref()`, `docs/cli.md`), and have a test.
- The 805 proving programs keep their bytes against the branch of PR 9116, but for two WASI programs that PR 9127 changes.
- A program that names a timer has at least 270 KB, since the library is generic code. `performance.now()` alone: 48 KB.

Still open: on linear memory an error of a timer reaches the host as a raw `WebAssembly.Exception`, as every error of an
export of numbers does there; a module with a top-level `await` and bridged exports is refused as before.
