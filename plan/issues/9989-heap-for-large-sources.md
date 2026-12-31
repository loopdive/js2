---
id: 9989
title: "The js2 command stops at Node's heap limit on a large bundle"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: cli
goal: performance
related: [6478, 9931, 9942, 9964]
assignee: "ttraenkler/claude-large-bundles"
loc-budget-allow:
  - src/cli.ts
---

# #9989 — The js2 command stops at Node's heap limit on a large bundle

## Problem

Node limits the heap of a process to 2 to 4 GB, whatever the machine has: 2.3 GB for Node 24 on 16 GB. A bundle of a
megabyte needs more, so `js2 bundle.js` ends with `JavaScript heap out of memory` after minutes, although the machine has
the memory. Until now one had to know `NODE_OPTIONS=--max-old-space-size=…`.

## Implementation Plan

- V8 reads the limit when the process starts. `v8.setFlagsFromString` changes nothing later (tried with Node 22 and 24),
  so it takes a new process.
- `src/cli-heap.ts`: `heapForSource` says how much heap a source gets, `ensureHeapFor` starts the command again with it.
  The new process has the same arguments and streams, gets the signals and gives the exit status. `src/cli.ts` calls it
  once it has read the input.
- Only for a source of 200,000 characters or more, as a small one would pay for the second start and gain nothing. A limit
  that somebody chose, by a flag or `NODE_OPTIONS`, stays. Bun, Deno and commands with Node built in are left alone.
- Not covered: a program of many small files. Its size is known only when the compiler has resolved it. `docs/cli.md`
  says what to do.

Acceptance: `tests/issue-9989-heap-for-large-sources.test.ts`; the 1 MB bundle compiles with the plain command.

## Result

Measured on 2026-12-27 on `2e9780cee`, Node 24, 16 GB, a bundle of 1 MB with `js2 bundle.js --ir` and Node's defaults for
the rest. Before: `JavaScript heap out of memory` after 4.5 minutes at 2.3 GB. Now: compiled and optimized in 13 minutes,
at most 9.2 GB seen, a module of 16.4 MB. A small program starts no second process, so its time does not change.
