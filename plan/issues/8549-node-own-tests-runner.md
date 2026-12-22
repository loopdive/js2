---
id: 8549
title: "Runner for Node's own tests (test/parallel, test/es-module) on the Prepared standalone path"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
task_type: infrastructure
area: testing
language_feature: node-builtin-modules
goal: node-compatibility
sprint: current
horizon: m
es_edition: n/a
related: [1575, 4567, 4568, 4569, 4570, 4572, 8054]
origin: "2026-12-22: Node compatibility has no measurement; the other Node lanes need one"
---
# #8549 — Runner for Node's own tests on the Prepared standalone path

## Problem

Nothing measures how much of Node js2 can run. #4567–#4570 and #4572 specify
providers and #1575 is a survey of the retired host lane; none specifies a
runner. This issue adds one. It is a measurement, not wired into CI.

## Implementation Plan

### Measurements before code

Probes on main `fa8a250c62`, 2026-12-22, one-file programs through
`compileMulti` with `prepared-program-required`, standalone:

| program | result | consequence |
| --- | --- | --- |
| `import assert from 'assert'` and a use | refused, `identifier "assert" is not in scope` | the path provides no Node module |
| `import path from 'path'`, unused | compiles and returns | a clean run does not prove the module exists: the runner checks the import graph itself |
| `process.on('exit', …)` | throws | no `process`, no `exit` event |
| `setTimeout(() => { throw … })` | throws | no event loop |
| `Promise.reject(new Error())` | returns, nothing reported | **an unhandled rejection is invisible** (Node: exit code 1) |
| `Promise.resolve().then(() => { throw … })` | returns, nothing reported | same |

Node v24.24.0 is commit `5ce7963b998f5e944b6f18def1dbe23e7e2e164d`; it has
4,787 test files in `test/parallel` and 237 in `test/es-module`.

### Target structure

`scripts/node-tests/`, one concern per file:

| file | owns |
| --- | --- |
| `pin.json` | release, commit id, sparse paths |
| `fetch.mjs` | sparse checkout into `.node-tests-cache/<commit>` (gitignored); checks that HEAD is the pinned commit and the tree is unmodified. The commit id is the checksum |
| `out-of-scope.json` | the reviewed list: file-name prefix and reason |
| `corpus.mts` | test files, seeded sample, scope lookup |
| `graph.mts` | the modules a test loads: missing ones, and what a clean finish cannot show |
| `verdict.mts` | pure: observations → one row |
| `summary.mts` | pure: rows → figures |
| `run.mts` | command line and the child that compiles and runs one file |

Reused, not copied: `scripts/ir-census/pool.mts` (JSONL, resume, timeout,
child replacement; it gains two options, files per child and the row of a lost
file), the compile options of `prepared-toolchain.mts`, the refusal and trap
description of `prepared-census.mts` (moved to `prepared-outcome.mts`, which
both now import), `ModuleResolver`/`resolveAllImports`/`keyedProjectGraph`
(#8054) for the import graph, `drainAndCaptureNativeStdout` and
`renderHarnessThrownText`.

### Verdicts

First match wins:

1. `out-of-scope`: the file is on the reviewed list. Nothing else excuses a file.
2. `timeout`: compile and run exceed the per-file limit.
3. `compile-refusal`: the program needs, while loading, a module js2 does not
   provide (reason: the first such module in evaluation order; all are listed),
   or the compiler refused or crashed, or its process died (memory limit).
4. `fail`: the program threw or trapped, or it finished but the finish proves
   nothing (next section).
5. `pass`: compiled, instantiated, module init and microtask drain returned,
   and nothing is left that the runner could not observe.

A module is provided when the compiler's resolver finds its source inside the
Node checkout. A `require` inside a function is listed as `lazyModules` and
does not decide the verdict: if it is reached, the program aborts by name.
When a module is missing the compile still runs, and the compiler's own first
refusal is recorded as `compiler`, because that is the next gap once the
module exists.

### `common.mustCall` and process exit

`mustCall` counts its calls in a `process.on('exit')` listener. The standalone
target has no `process` and emits no `exit`, so **it is not honoured yet**, and
such a file never counts as a pass: a program whose loaded modules
register an exit listener, set or call a process exit status, use promises
(unhandled rejections are invisible) or schedule timers gets `fail` with
`finished, but unverified: …`. `test/common/index.js` itself registers a
leaked-globals check on `exit`, so this covers every test that requires it.
When js2 gains the `exit` event, rejection tracking or an event loop, the
matching rule in `graph.mts` is replaced by an observation.

### Not covered

- `// Flags:` are recorded on the row, not applied: js2 has no such flags.
- `parallel.status` (Node's flaky list) is not read.
- `test/fixtures/wpt` and `tools/` are not fetched.

### Acceptance criteria

- Node's files run unmodified; the runner refuses a modified checkout.
- The summary shows both denominators (all files, in scope) and unmeasured files.
- A resumed run refuses rows of another compiler or Node commit.
- No false pass: tests cover a missing but unused module, an exit listener, a
  dropped rejection.
- Quality: no second pool, options record or trap reader; `prepared-census.mts`
  output is unchanged by the extraction.

## Result

Compiler `fa8a250c62` (main), Node v24.24.0, 2026-12-22, 150 files drawn from
all 5,024 with seed 8549, `--jobs 1 --timeout-s 180`:

| | files |
| --- | --- |
| pass, all files | 0 / 150 |
| pass, in scope | 0 / 138 |
| compile-refusal | 138 |
| fail, timeout, unmeasured | 0 |
| out of scope | 12 |

- First reason: `module not provided: assert` 123, `module not provided: module`
  15. There are only these two.
- Every in-scope file of the sample loads `test/common/index.js`, which alone
  needs `assert`, `fs`, `net`, `path`, `util`, `worker_threads`, `child_process`,
  `url` and `buffer` (138 each). Next: `crypto` 17, `module` 15, `http` 13,
  `stream` 12, `http2` 10, `test` 9.
- The compiler's own first refusal, behind the missing modules: `module binding
  module has no exact typed storage: unsupported` in `common/index.js` (107),
  `export allowGlobals has no local binding …` in `common/index.mjs` (9),
  `complete synchronous numeric or Boolean function declarations are required`
  (7), a class in a program of more than one source, #7842 (8 in seven names),
  `export fixturesDir has no local binding …` in `common/fixtures.mjs` (6), and
  `function main returns Promise<void>` (1).

A scan of the sources (no compile) shows the ceiling today: of the 4,641
in-scope files exactly one names no other module at all,
`parallel/test-regression-object-prototype.js`, and it passes. Outside
`test/common`, the tests themselves name `assert` in 4,015 files, `fs` 682,
`child_process` 487, `http` 462, `net` 428, `stream` 371, `http2` 325,
`crypto` 316, `path` 300 and `test` 288.
