---
id: 10733
title: "`--native --train`: optimize a native program by a run of it"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
language_feature: native-programs
goal: performance
parent: 9038
related: [10549, 10652, 10656, 10701, 10728]
---

# #10733: Train native programs

## Problem

V8 optimizes a server by what it sees while the server runs; a native program of js2 is built without that knowledge.
clang can use counters of a run, and `--native-profile-generate` with `--native-profile-use` (#10652) offers that by hand,
but not for servers in practice:

- A server is ended by a signal, and then the program writes no counters.
- The second build of `examples/http-server/server.cjs` takes 14 minutes, because all of the program is one input of clang.
- It takes three commands and `llvm-profdata`.

`--train` (#10701) does all in one command, but only for modules without imports.

## Implementation Plan

- `src/cli.ts`: `--train` with `--native`. `src/cli/training.ts`: `loadNativeTraining` runs the script with the path of the
  program and gives its child processes a place for the counters. Both loaders share the check of the default export.
- `src/native/build-executable.ts`: `buildTrainedExecutable` (#10656) does the work, so its callback may wait, and the
  number of jobs and the size limit get defaults. A program with more than 8 MB of LLVM text goes to clang in parts, as
  one without counters does, also for the two manual options.
- `src/native/training-end-c.ts`: the counting program writes its counters at SIGTERM and SIGINT.
- `examples/http-server/train.mjs`: a script for the server.

### Acceptance criteria

- One command trains the example server, in minutes.
- The trained server needs less time of its own than the untrained one; cold start and memory stay.
- The result has no counters and no signal handlers.
