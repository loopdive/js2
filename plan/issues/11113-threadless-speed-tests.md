---
id: 11113
title: "Speed tests: packages for Node that require worker_threads"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [11107, 11112]
---

# Speed tests: packages for Node that require worker_threads

A program for Node gets a `worker_threads` of one thread alone from `compileWithThreads`. The speed tests join their
programs themselves (`scripts/lib/resolved-program.mjs`) and left that step out, so a package that requires the module
threw as soon as it was loaded, or when the program started. jest's speed test also did not ask for a program for Node:
graceful-fs reads `global` while it loads, and it threw at the start in every build.

## Implementation Plan

- `resolvedProgram` runs the step of the compiler, `withThreadlessModule`, for a program made for Node.
- jest's speed test takes the setting that jsdom, TypeScript and webpack have, `PRIVATE_NODE`.
- Acceptance: a package that requires the module starts, and jest's speed test runs.

## Result

Test: `tests/issue-11113-threadless-packages.test.ts`.
