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

## Result

`examples/http-server/server.cjs` with the changes of #10708 and #10728, `GET /products`, one core for the server, on
2026-12-31 on a cloud box with four cores, Node 24.24. Medians of 6 rounds; the requests a second scatter by a third.

| | untrained | trained | Node |
| --- | --- | --- | --- |
| own time per request, 64 connections | 8.6 µs (best 7.1) | 7.1 µs (best 6.4) | 9.4 µs (best 8.4) |
| CPU time per request, with the system's | 18.6 µs | 16.2 µs | 16.1 µs |
| requests a second | 53,300 | 61,600 | 61,700 |
| one connection | 41.8 µs | 40.5 µs | 41.4 µs |
| first answer | 7.4 ms | 6.4 ms | 34.5 ms |
| memory | 13 MB | 12 MB | 73 MB |

Four more rounds of the trained server and Node alone: 63,700, 60,100, 59,200 and 67,300 against 54,100, 47,800, 45,700
and 55,600. So the trained server is level with Node or ahead of it. The command takes 125 seconds in all.

The system takes about 2 µs longer for a request of js2's server than for one of Node's, with as many calls. `write` and
`read` in place of `writev` and `readv` do not change it. Open.

Not covered: programs with workers (refused, as only the first process would count) and servers on Windows, where no
signal reaches the program.
