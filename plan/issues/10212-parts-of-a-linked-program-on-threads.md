---
id: 10212
title: "The parts of a linked program are compiled at the same time"
status: blocked
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: tooling
goal: performance
related: [10129, 10172, 10208]
assignee: "ttraenkler/bundle-lane"
flat-dir-budget-allow:
  - src/cli-part-threads.ts # 2026-12-27 (#10212): beside cli-library-store.ts, the other half of the command line's hosts
  - src/part-worker.ts # 2026-12-27 (#10212): an entry of the package's build, like cli.ts
---

# #10212 — The parts of a linked program are compiled at the same time

Paused on 2026-12-27 by the project lead. Based on PR 9932 (#10129), which is not on main. Not reviewed, no tests yet.

## Problem

`--package-link static` compiles one part after the other, though the parts before the last ask nothing of each other.

## Implementation Plan

- `src/ir-option/part-compile.ts`: the compile of a part as data (`PartJob`), `compilePart` for any thread, `answerJob` for a
  helping one, and the `PartThreads` that a host can set (`usePartThreads`).
- `src/cli-part-threads.ts`: threads of the command line, by processors and free memory. A thread that fails gives no answer
  and the asking thread compiles the part. `src/part-worker.ts` is the thread, an entry of the package's build.
- `src/ir-option/linked-packages.ts`: starts the early parts, waits until none waits for a thread, compiles the last part.
- A part with code that js2 does not support is compiled by the asking thread: the error names a place that only it knows.

Acceptance: the same bytes with and without threads; a program with Acorn, Lodash and Moment builds sooner.

## State

It builds and typechecks, and a linked program comes out. The threads do NOT speed it up yet: Acorn, Lodash and Moment
took 246 s with 314 s of processor time (2026-12-27, Node 24, 4 cores), so nearly all of it ran on one thread. In a run with
messages at the start and end of each thread, none was printed. First thing to find out: does `partThreads()` answer any threads
in the built package (does `usePartThreads` reach the same module, is `part-worker.js` found beside the chunk)?

The estimate of memory (9 KB for each character) comes from one part: 320,000 characters, 3.2 GB.
