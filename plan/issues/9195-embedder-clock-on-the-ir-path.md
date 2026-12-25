---
id: 9195
title: "ir: true: Date reads the embedder's clock (clock@1) on WasmGC and linear memory"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8154, 8920, 8980, 9059, 9168, 9177]
---

# #9195 — the embedder's clock on the IR path

## Problem

`compile(source, { ir: true })` makes a closed module, in which `Date.now()` answers 0 and `new Date()` is 1970-01-01.
The old path imports `env.__date_now` as the capability `clock@1`. The playground's calendar showed January 1970.

## Implementation Plan

- #8920 gave the question a name (`CLOCK_NOW` in `src/shared/contracts/host-time.ts`) and answers it for WASI by giving
  the finished module's function another body. An embedder's clock is the same step with another import:
  `src/runtime/platform/embedder/host-clock.ts`.
- What both environments do moves out of the WASI `CommandModule` into `src/runtime/platform/host-functions.ts`: opening
  a finished module, importing host functions in front of its own, giving a function another body, finding it by name.
- A start that reads the clock must not run while compiling (#9059). The trial run traps where the program asks the time,
  and a start that traps stays at run time. So a program that has `Date` but does not ask at its start keeps the
  evaluated start, and a program that never asks keeps no import.
- The option `hostClock` turns it on; `ir: true` sets it. The test262 entry and WASI stay as they are.
- `clock@1` accepts its embedder provider for the environment `unknown` too, which is what the linear target has.

Not part of this: `performance`, and waiting for a deadline (`AGENT_NOW`, `AGENT_WAIT`). Those two belong together, or a
program that has waited reads a time before its deadline.

## Acceptance criteria

- `Date.now()`, `new Date()` and a start that reads them answer the host's time on both backends.
- A program that reads no clock has no import.
- Quality: importing and renumbering exists once for WASI and the embedder.

## Result

`tests/issue-9195-embedder-clock.test.ts`, 8 tests. The WASI command tests of #8920 pass unchanged on the shared helper.
