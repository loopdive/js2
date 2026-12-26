---
id: 8920
title: "IR path: a compiled program has no input or output, so linear memory programs can only return numbers"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: n/a
goal: platform
related: [2643, 4565, 7188, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8920 — IR path: a compiled program has no input or output, so linear memory programs can only return numbers

## Problem

Linear memory output is the one that runs on engines without WasmGC, which are
the ones that matter for embedding. The programs run there, but they cannot talk:

- `console.log` compiles and prints nothing: the module has no imports.
- The `wasi` target of the Prepared path refused all 13 programs tried, even one that only
  computes with numbers (`js.string.const is unavailable under string-const policy storage=unsupported`).
- Exports take and return primitives, so text cannot go in or out.
- `Date.now()` answers 0, as no clock is there to ask.
- `JSON.parse` in a program without top-level code traps (`JSON.parse in a program without top-level code`).
  A module that only exports functions, the usual shape on an edge platform, is
  such a program. One unrelated top-level statement makes it work.
- The CLI cannot select this path; `--target linear` is the older linear
  backend, which compiled 1 of the 13 programs, and drops `console.log` without a message.

Measured 2026-12-24 at `93444e9a1` with `compilePreparedBenchmark`.

## Implementation Plan

1. One backend-independent output and input operation in the IR (bytes to and
   from a file descriptor), lowered to WASI `fd_write` and `fd_read`. On linear
   memory the bytes are already where WASI wants them.
2. `console.log`, `process.stdout.write`, `readSync` and `writeSync` ask that
   operation. Clock and random use the same provider table.
3. Remove the top-level-code condition from `JSON.parse`.
4. A CLI switch for the path once 1 and 2 work.

Acceptance: `examples/cloudflare-worker/handler.ts` compiled to linear memory
answers the same request on Wasmtime, in workerd and in wazero; both backends
share the operation and its provider table.

### Design of the first part (output, clock, waiting, random)

No IR operation and no second lowering: a program is the same closed module in every environment. `lowerPreparedProgram`
turns it into its backend's form, and for the WASI environment `toWasiCommand`
(`src/runtime/platform/wasi/command-module.ts`) then connects that finished module to its host. It

- replaces the bodies of the functions a program asks for the time with (`src/shared/contracts/host-time.ts`) and
  seeds `Math.random`;
- hands over the printed text, read through the functions a module already prints with, so one flush serves both
  backends;
- exports `_start` in place of the start-up.

Rejected: a `fd_write` operation in the IR. Every string-output resource and both lowerings would need a WASI variant,
where one step behind them is enough. The step works in place, by the walk with which the ordinary pipeline
renumbers functions for a late import (`src/wasm/physical/live-function-shift.ts`, taken out of `late-imports.ts`). The UTF-8 encoder is the
one of `encodeURI` (`src/runtime/wasmgc/values/utf8-encode-instrs.ts`).

The environment is its own axis: `target: "wasi"` is WasmGC on WASI, `target: "linear", environment: "wasi"` is linear
memory on WASI. The Prepared path no longer has a `wasi` pipeline of its own that could refuse programs.

Code quality: the `Math.random` and time rows are files of their own beside their siblings, which takes them out of
`native-source-objects.ts`; the agent's time is asked in two places (`AGENT_NOW`, `AGENT_WAIT`) instead of being computed at each.

## Result of the first part (2026-12-24)

Measured with Wasmtime 52.0.1 and Node's WASI host, both backends:

- `console.log` prints UTF-8 through `fd_write`, also before an uncaught exception, before a wait, and after a call of an
  exported function.
- Timers, `await` of a timer and `Atomics.wait` wait through `poll_oneoff`; `Date.now()` and `new Date()` read
  `clock_time_get`; `Math.random()` starts from `random_get`. A program imports only the calls it needs, and the
  compile result lists them.
- A non-blocking pipe that is full is waited for, not skipped. Any other error of `fd_write` ends that hand-over.
- `environment: "wasi"` in the ordinary pipeline, and a program that exports `_start` or `memory`, are compile errors.
- 805 programs of the byte-identity corpus: 2 differ, the two that ask for the `wasi` target. Programs that read the time
  or wait changed by one small function.

Open:

- Input, `process.stdout.write`, `readSync` and `writeSync`; `console.error` on file descriptor 2.
- `JSON.parse` in a program without top-level code, and text in and out of exports.
- The CLI switch, and the package's `ir: true` with the WASI target.
- On linear memory nothing is freed while `_start` runs, so a program that prints from a timer without end grows. Printed
  text itself is dropped once it is handed over: 100,000 exported calls that print a line need 48 MB, where they stopped
  at 4 GB after 12,609 calls before.
- A timer or a promise reaction that an exported call starts never runs: only `_start` drains the jobs.
- An exception in a timer callback does not end the program, whose exit code stays 0; node ends it with 1.
- A trap (not an exception) loses what was printed since the last wait.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `aea422c2f0` (2026-12-24).
