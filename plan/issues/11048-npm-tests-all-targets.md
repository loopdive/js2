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
  which `main` reads each time the module returns. Its clocks jump to the next timer, as in the lanes of the modules. An
  exception that nothing catches fails the test that runs, as there. No compiler file changes.
- `run.mjs --all-targets` runs all three. The same tests count on each: those that pass in Node. Each target halves a program that
  gives no result on its own, so a file that stops a native program does not cost the others their result.
- On the npm page's data `tests` stays WasmGC. `tests.targets.linear` and `tests.targets.native` have `passed`, `total`
  and `kind`, as agreed with the session that owns the page. They also have `executed`, and `reason` where a program gave no
  result. Such tests count as not passed, as on WasmGC.

Reused: the registry, the boundary and its runner, `buildExecutable`, `summarizeUpstreamRuns`.

Limits:

- A native program has none of Node's web globals (such as `URL` or `crypto`). A package whose tests need them gives no result
  there, with the reason in the data.
- A test that ends a native program costs the tests behind it what earlier tests had prepared, because they run in a new one.
- Linear memory and native together get 90 minutes for a package once WasmGC is done. What is left then counts as not passed.
- The tests are compiled without js2's optimizer (`prefer: "quick-build"`), which changes no result by its contract. A fault of
  the optimizer alone would not show in these scores. With it, programs with much of Node's library reached the time limit.

## Result

Original tests that pass, 2027-01-02, in a cloud container with three packages at a time:

| Package              |     WasmGC | Linear memory |     Native |
| -------------------- | ---------: | ------------: | ---------: |
| ansi-regex           | 542 of 543 |    542 of 543 | 542 of 543 |
| supports-color       |   55 of 55 |      55 of 55 |   55 of 55 |
| mime-types           |   47 of 47 |      47 of 47 |   47 of 47 |
| glob-parent          |   19 of 19 |      19 of 19 |   19 of 19 |
| json-schema-traverse |   10 of 10 |      10 of 10 |   10 of 10 |
| safe-buffer          |     7 of 7 |        7 of 7 |     7 of 7 |
| escape-string-regexp |     3 of 3 |        3 of 3 |     3 of 3 |
| path-key             |     1 of 1 |        1 of 1 |     1 of 1 |

After a merge of main the same day, which changed how the programs are written, path-key and escape-string-regexp were
measured again, with the same results, and supports-color for the first time. The others were not.

The table was measured with the optimizer. Without it, path-key, glob-parent and mime-types gave the same results. Compiling
path-key's tests took 82 s instead of 147 s for WasmGC and 84 s instead of 143 s for linear memory, one run each. Larger packages are not
measured on the two new targets yet; CI does that with its next run of the npm page.

Review by an agent with fresh context: nine findings, all fixed or stated as limits above. The main ones were about native runs: one
file could cost the others their result, and a time limit or an uncaught exception lost results.
