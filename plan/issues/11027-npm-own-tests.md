---
id: 11027
title: "Score the popular npm packages by their own unit tests"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: npm-compat
goal: npm-library-support
sprint: Backlog
---

# #11027 — Score the popular npm packages by their own unit tests

## Problem

On the npm page about 25 well-known packages are scored by their own test suites. The 53 popular packages
([#10244](10244-npm-popular-packages.md)) are scored by three sample calls each. Thomas, 2027-01-01: "The npm packages should run
their own unit tests and get a score".

The published packages do not contain their tests, so they come from the packages' repositories.

## Implementation Plan

- `tests/dogfood/own-tests/packages.json` names each package's repository, its tag and commit at the measured version,
  and which files are tests. No package gets code of its own.
- `checkout.mjs` fetches the tag, checks the commit, and adds what only the published package has (its built files).
- `frameworks/` holds the part of each test framework that the packages use (ava, tap and tape, node:test, mocha,
  vitest, uvu, ubqtest), as modules that js2 compiles. All of them register with the registry that the existing
  upstream suites use (`upstream-suite-runner.mjs`).
- `run.mjs` builds one program of all test files and halves it where a program gives no result, so that a file which
  stops a program costs only itself. It runs in Node first: a test that fails there fails for a reason of this setup and
  does not count, but is reported. Then it runs compiled by js2.
- `generate-npm-compat-report.mjs` uses that score and keeps the sample calls as `tests.packageApiWorkload`.

Reused: `summarizeUpstreamRuns`, `compileProjectInWorker`, `upstreamSuiteEvidence`, and the install of
`popular/setup.mjs`, now the shared `installOnce`.

### Acceptance criteria

- One command runs any package's own tests: `node --import tsx tests/dogfood/own-tests/run.mjs --package <name>`.
- A test that the setup cannot run is counted as such, never as a pass or as a failure of js2.
- No code for a single package.

## Result

42 packages have their tests set up. In Node about 13,300 of their original tests run and count.

Compiled by js2 (standalone WasmGC, measured 2027-01-01 on main 6fe3b0ba9), the packages tried so far:

| Package              | Passed  |
| -------------------- | ------- |
| path-key             | 1 / 1   |
| escape-string-regexp | 3 / 3   |
| safe-buffer          | 7 / 7   |
| json-schema-traverse | 10 / 10 |

Before the review's corrections (main e7d9deb29): ansi-regex 542 / 543, brace-expansion 42 / 52, ms 0 / 49. ms: js2 stops
with `ReferenceError: expect is not defined` where the module starts. The cause is not known.

An independent review found cases where a failed test counted as passed, and test files that disturbed each other. So:

- All frameworks run a test through one class, `TestRun`: it counts assertions, holds a test to its plan, waits for
  what the test started, and always cleans up.
- Hooks and the file's name belong to one test file, also where a file before it awaits.
- Each program ends with a test that has to fail. Where it passes, the program gives no result.
- A package gets 150 minutes. What is left then counts as not passed.

## Still open

- ajv, zod, react-is, @babel/parser, @babel/types, esbuild and color-name have no pin yet.
- Not in the setup: stored snapshots, mocked modules, `testdir` of ubqtest and tap. lru-cache, minimatch and glob lose
  tests to that.
- Two test files of ws open network connections and do not end. They are left out and reported as `deferred`.
- Scores for linear memory and native (`tests.targets.linear`, `tests.targets.native`).
- The packages' type definitions, for the compiler and for checking results.
