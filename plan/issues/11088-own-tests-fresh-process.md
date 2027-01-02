---
id: 11088
title: "Own tests: the compiler's memory stays in use while a package's tests run"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bug
area: test
goal: npm-library-support
sprint: Backlog
related: [7013, 11027, 11048]
---

# #11088 — run a package's compiled tests in a new program

## Problem

`tests/dogfood/upstream-suite-compile-worker.mjs` compiles a package with its tests and then runs them in the same process.
The compiler's memory stays: with 37 test files of ajv the process held 5.9 GB while the tests ran, which need 0.4 GB
(2027-01-02, 16 GB machine). The kernel stopped it twice, and the runner started over with half of the files. Its message
was the marker `__JS2WASM_COMPILE_COMPLETE__` and not that the process had been stopped.

## Implementation Plan

- The worker writes the valid binary to a file and goes on as a new program with `process.execve`. The parent sees one
  process with the same pipes and the same two deadlines, so it does not change.
- The parent says how a worker ended and in which stage, in one place for its three cases.

### Acceptance criteria

- The same results as before.
- The process that runs the tests does not load the compiler.

## Result

Test: `tests/issue-11088-own-tests-fresh-process.test.ts`.
