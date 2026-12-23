---
id: 8549
title: "Runner for Node's own tests (test/parallel, test/es-module) on the Prepared standalone path"
status: done
created: 2026-12-22
updated: 2026-12-23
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
related: [1575, 4567, 4568, 4569, 4570, 4572, 8054, 8802]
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
| `pin.json` | repository, release, commit id |
| `fetch.mjs` | sparse checkout into `.node-tests-cache/<commit>` (gitignored); checks that HEAD is the pinned commit, the tree is unmodified and no needed file is left out. The commit id is the checksum |
| `out-of-scope.json` | the reviewed list: file-name prefix and reason |
| `corpus.mts` | test files (listed from the commit, not from the tree), file list, seeded sample, scope lookup |
| `source-facts.mts` | what one source names and leaves unproven (#8802) |
| `graph.mts` | the modules a test loads, the missing ones, and the program to compile: CommonJS files are one script (#8802) |
| `unverified.mts` | what a clean finish cannot show |
| `measure.mts` | compiles and runs one file: its row |
| `identity.mts` | what the rows of an output file were measured with |
| `verdict.mts` | pure: observations → one row |
| `summary.mts` | pure: rows → figures |
| `run.mts` | command line |

Reused, not copied: `scripts/ir-census/pool.mts` (JSONL, resume, timeout,
child replacement; it gains files per child, the row of a lost file, a start-up
message and the phase a file was lost in), the compile options of `prepared-toolchain.mts`, the refusal and trap
description of `prepared-census.mts` (moved to `prepared-outcome.mts`, which
both now import), `ModuleResolver`/`resolveAllImports`/`keyedProjectGraph`
(#8054) for the import graph, `drainAndCaptureNativeStdout` and
`readThrownValue`.

### Verdicts

First match wins:

1. `out-of-scope`: the file is on the reviewed list. Nothing else excuses a file.
2. `timeout`: compile and run exceed the per-file limit.
3. `compile-refusal`: the program needs, while loading, a module js2 does not
   provide (reason: the first such module in evaluation order; all are listed),
   or that a function, branch or `try` in it names, or the compiler refused or
   crashed, or the process died during the compile (memory limit).
4. `fail`: the program threw or trapped, the process died during its run, or it
   finished but the finish proves nothing (next section).
5. `pass`: compiled, instantiated, module init and microtask drain returned,
   and nothing is left that the runner could not observe.

A file the runner itself failed on (an error before the compile, a process
killed from outside) is `unmeasured`: no verdict, counted apart, retried by a
resumed run. A child that dies before it is ready ends the run.

A module is provided when the compiler's resolver finds its source inside the
Node checkout and, for a `require`, Node's own resolver finds the same file, or
when a `require` in a program without ES modules names one of Node's modules that
loads on js2's bindings (#8802), which `process` never does. A
`require` inside a function, a branch or a `try` is listed as
`conditionalModules`. A missing one refuses the file too, after those every load
needs: the program could catch the abort.
When a module is missing the compile still runs, and the compiler's own first
refusal is recorded as `refusal`, because that is the next gap once the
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
matching rule in `unverified.mts` is replaced by an observation.

The other rules there, each with the same verdict:

| program | why a finish proves nothing |
| --- | --- |
| uses `eval`, `Function` or `.constructor` | the code in the string is not scanned |
| has a static `import` or `export … from`, in any loaded file | js2 accepts a name that is not exported, a directory or a path without extension, JSON without attributes. **So no ES module with an import can pass yet** |
| names something Node defines and js2 may lack (`process`, `Buffer`, `typeof module`, `import.meta`, `this` of a CommonJS file; not `require(…)`, `module.exports`, `exports.x`) | `typeof` hides the difference |
| a loaded file fails `node --check` | js2 does not report every early error |

The rules go by name, also where the name is shadowed: that can cost a pass, not
give one. A name put together at run time (`globalThis['Pro' + 'mise']`) is not
seen; js2 refuses or aborts on the ones tried.

### Not covered

- `// Flags:` are recorded on the row, not applied: js2 has no such flags.
- `parallel.status` (Node's flaky list) is not read.
- `test/fixtures/wpt` and `tools/` are not fetched.

### Acceptance criteria

- Node's files run unmodified; the runner refuses a modified checkout.
- The summary shows both denominators (all files, in scope) and unmeasured files.
- A resumed run refuses rows of another compiler (commit, and hash of the changes
  to `src`, `scripts`, `tests`), Node commit, engine, time or memory limit, and
  rows without a `.run.json`.
- No false pass: tests cover a missing but unused module, an exit listener, a
  dropped rejection, and programs that the installed Node fails.
- Quality: no second pool, options record or trap reader; `prepared-census.mts`
  output is unchanged by the extraction.

## Result

Compiler `src/` of `b8d011520d` (main `70086d3158` merged), Node v24.24.0,
2026-12-22, 150 files drawn from all 5,024 with seed 8549,
`--jobs 2 --timeout-s 180` (the first run, on `fa8a250c62`, had the same figures):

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

What a program threw cannot be read: a Prepared module exports neither its
exception tag nor the renderer the ordinary path emits, so such a row says
`unknown thrown value: the module exports no exception tag`. Traps and aborts are
named. Exporting the tag is a compiler change and not part of this issue.

## Review

An adversarial review on 2026-12-22 found these.

| finding | resolution |
| --- | --- |
| false passes: `for await` over a throwing thenable, `eval`, `Function`, ES module links | rules in `unverified.mts`. About 250 small programs compared with the exit code of the installed Node v22.23.5 showed more, fixed too: early errors, `await using`, guards on names js2 lacks, a `require` only the compiler resolves. No false pass is left among them |
| a narrowed checkout shrinks the denominator | files come from `git ls-tree`; a needed file that is absent or whose changes git ignores refuses the run; the paths are no longer in `pin.json` |
| a child dying at start-up is a `compile-refusal` | start-up message and phases, see Verdicts |
| `.git` without a commit stops the fetch | the fetch continues from any state; git no longer looks for a repository above the checkout |
| duplicate `--files` lines | each file once; the figures count a file once |
| resume identity | `identity.mts` |
| `[object WebAssembly.Exception]` as a reason | says that the value cannot be read, see Result |
| the text on function-level `require` | corrected above |
| `--jobs x`, cut-off last row, `threw` rows | clear error; the row is dropped and measured again; retried |
