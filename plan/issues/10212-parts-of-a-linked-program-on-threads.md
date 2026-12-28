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

Threads started before, but each gave up: it could not look up the places. The shipped package started none at all, because
Vite had put the text of `part-worker.ts` in the place of its address. Now, on 2026-12-28 (Node 24, 4 cores, 16 GB, `-O0`,
one run each, the compiled library stored, the same bytes with and without threads):

| Program | Parts, one after the other | Parts on threads | One whole program |
|---------|------|------|------|
| Acorn, Lodash, Moment (before #10218 was on main) | 238 s | 98 s | 188 s |
| Acorn, Marked, Moment (the package as built) | 115 s (141 with 26 for the library) | 76 s | 61 s |

So threads make the first build of a linked program sooner, but it beats a whole build only where a package takes long. What
linking is for stays the next build after an edit. A program with texts for QuickJS (#10218), as every one with all of
Lodash, is compiled whole on main now.

It gives a program of the size of Acorn alone nothing: there is no second part that takes long.

The estimate of memory (9 KB for each character) comes from one part: 320,000 characters, 3.2 GB.

Tests: `tests/issue-10212-part-threads.test.ts` (the threads), `tests/issue-10129-package-link.test.ts` (same bytes, warnings
and places, also when a thread fails).

The adversarial review (2026-12-28) found 13 points. Not changed: a job carries the user's text of the whole program, which is
little beside the 9 KB that each character takes in the compile, and the small start part has a thread of its own.
