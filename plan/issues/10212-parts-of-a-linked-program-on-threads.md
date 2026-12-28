---
id: 10212
title: "The parts of a linked program are compiled at the same time"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-27
updated: 2026-12-28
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

## Problem

`--package-link static` compiles one part after the other, though the parts before the last ask nothing of each other.

## Implementation Plan

- `src/ir-option/part-compile.ts`: the compile of a part as data (`PartJob`), `compilePart` for any thread, `answerJob` for a
  helping one, and the `PartThreads` that a host can set (`usePartThreads`).
- `src/cli-part-threads.ts`: threads of the command line, by processors and free memory. A thread that fails gives no answer
  and the asking thread compiles the part. `src/part-worker.ts` is the thread, an entry of the package's build.
- `src/ir-option/linked-packages.ts`: starts the early parts, waits until none waits for a thread, compiles the last part.
- `src/ir-option/edited-text.ts`: the way back to the user's text becomes data (`EditedText`, `FileOrigins`), because every
  spot that can throw names its place and a thread cannot be given a closure. `userPlace` replaces the two equal
  `locate` closures of `compile.ts` and `javascript-program.ts`.

Code quality: one function finds a place in the user's text, for all forms of a program; no second way to compile a part.

Acceptance: the same bytes with and without threads; a program with Acorn, Lodash and Moment builds sooner.

## Result

Threads started before, but each gave up: it could not look up the places. Now (2026-12-28, Node 24, 4 cores, `-O0`, one
run each, the compiled library stored) Acorn, Lodash and Moment build in 98 s with threads and 238 s without, with the same
bytes. In one whole program they take 188 s. The first build, which makes the library too, takes 147 s.

It gives a program of the size of Acorn alone nothing: there is no second part that takes long.

The estimate of memory (9 KB for each character) comes from one part: 320,000 characters, 3.2 GB.

Tests: `tests/issue-10212-part-threads.test.ts` (the threads), `tests/issue-10129-package-link.test.ts` (same bytes, warnings
and places, also when a thread fails).
