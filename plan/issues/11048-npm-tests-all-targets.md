---
id: 11048
title: "Run the npm packages' own tests on linear memory and as native programs, too"
status: done
created: 2027-01-01
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: npm-compat
goal: npm-library-support
sprint: Backlog
---

# #11048 — Run the npm packages' own tests on linear memory and as native programs, too

## Problem

Thomas, 2027-01-01, on the npm page: "The page should not be limited to one target". The packages' own tests
([#11027](11027-npm-own-tests.md)) ran on WasmGC only.

## Implementation Plan

- The worker that compiles upstream tests (`upstream-suite-compile-worker.mjs`) takes the target from `DOGFOOD_TARGET`. A
  module for linear memory has the same exports and imports as one for WasmGC, so the rest of the lane stays as it is.
- A native program is made from that module for linear memory, as `js2 --native` does, but with its own `main`
  (`own-tests/executable.c`) and without clang's optimizer. That takes seconds: nothing is compiled by js2 again. The program
  runs the tests through the same boundary and begins again behind a test that ends it.
- A native program has no host that wakes it. `executable-worker.mjs` turns that import into a variable of the module,
  which `main` reads each time the module returns. No compiler file changes.
- `run.mjs --all-targets` runs all three. The same tests count on each: those that pass in Node.
- On the npm page's data `tests` stays WasmGC. `tests.targets.linear` and `tests.targets.native` have `passed`, `total`
  and `kind`, as agreed with the session that owns the page.

Reused: the registry, the boundary and its runner, `buildExecutable`, `summarizeUpstreamRuns`.

Limits: timers of native programs take their real time, in the modules the clock jumps. Linear memory and native together get 90
minutes for a package, after the 150 minutes of WasmGC.

## Result

Being measured.
