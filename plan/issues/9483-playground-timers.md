---
id: 9483
title: "Playground: programs with timers run, and a new run ends the one before"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: easy
task_type: bugfix
area: website, tests
goal: ir-full-coverage
sprint: current
related: [9257, 9261]
---

# #9483: Timers in the playground

## Problem

Since #9257 a program with a timer imports `env::__monotonic_now` and `env::__wake_after`. The playground's embedder
provides only the clock and the page, so it refuses the example `js/async.ts`: "This program needs imports the
standalone embedder does not provide". Measured 2026-12-25 on 8f96842130, on WasmGC and on linear memory.

With timers that really wait, a program also outlives its run: an interval would go on after the next Run.

## Implementation Plan

- `standalone-embedder.ts` provides `monotonic-clock@1` and `wake@1`; `buildCompiledImports` has both already. The new
  `stop()` of a program cancels its timers.
- `main.ts`: what a run keeps going (timers, reading its output, the demo cycle) is one list of cleanups instead of three
  variables with a check each. `endRun` ends it before each compile and each run.

## Acceptance criteria

- `js/async.ts` waits for its timers on both backends.
- After a second Run, only the second program prints.
- Quality: one place ends a run.

## Result

`tests/playground-full.test.ts` checks the times that `js/async.ts` prints, and `stop()`.

Checked in Chromium on 2026-12-25 on the built site, on both backends: `js/async.ts` takes about 190 ms one after the
other and 32 ms together (before #9257: 5 to 10 ms, timers did not wait). A program with an interval, run twice, prints
only from the second run.
