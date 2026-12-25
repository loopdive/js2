---
id: 9319
title: "A CommonJS program has Node's process and globals, and tells how it ended; Node's tests run on one compiled library"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
goal: npm-library-support
parent: 9038
depends_on: [9186, 9227, 9318, 9327]
related: [8549, 8635, 8802, 9294, 9347]
---

# #9319: What a program finds in Node beside its modules

## Problem

Node's `test/common/index.js` uses `process` as an emitter (`process.on('exit', …)`), Node's global names (`Buffer`,
`URL`, `AbortController`, …) and the end of a program: `common.mustCall` counts its calls in a listener of `exit`. js2's
CommonJS programs had none of that. The runner for Node's tests (#8549) could therefore pass none of them, and called
each timer and each promise "unverified". With the whole helper file a test also took over ten minutes to compile.

## Implementation Plan

- **`runtime/entry.js`** does what Node's C++ does around each entry into a program: the queues after it, `beforeExit`,
  `exit`, `uncaughtException`, and the exit code. It hears of rejections through `__js2wasm_track_rejections` (#9327).
- **`runtime/globals.js`** defines the globals a program names, each made at its first read; `globals.mts` is the one
  table of where each comes from. A global js2 lacks throws by name when it is read.
- **`process`**: a member that js2 lacks is declared absent and throws by name. The build stops where one of Node's own
  files reads a member without a word on it, and the runner reports the ones a test reads.
- **`commonjs.mts`** has one text for the part that holds Node's modules (`runnerText`) and one for the files of a
  program. Together they are the program as one script; apart, a compiled library (#8635) and a small program on it.
- **Runner**: `stored-library.mts` compiles the modules once for a run. A test passes where its last line says that it
  ended with nothing missing, no error and exit code 0; what a script hears of itself is no doubt any more.

Acceptance: a program with listeners, timers, rejections and exit codes prints what Node prints; a test with a wrong
expectation fails with Node's text; the runner's own tests hold; no change to a compile without these modules.

## Result

Sample of 150 of Node's tests (seed 8549, Node 24.24.0, 138 in scope), measured 2026-12-25 with `scripts/node-tests/run.mts`
and the tagged templates of #8955 and #9123, which `test/common` needs, merged in:

| | before | now |
| --- | --- | --- |
| pass | 0 | 15 |
| run, and do not pass | 0 | 38 |
| a module is missing | 138 | 85 |

- The library of all modules that the sample asks for compiles in 8.5 minutes (142 MB, 9.3 GB of memory); a test on it takes
  42 seconds in the median with three at a time. `parallel/test-path-basename.js` as one program took over 11 minutes.
- Each of the 53 tests that ran ends in js2 as the same program ends in Node on js2's bindings, so what fails there is a
  missing part of Node: a file system that can be written to (8), `process.execPath` (4), UDP (4), `cluster` (3). Five skip
  themselves (Windows, crypto, Intl), which the runner does not count as a pass.
- `tests/issue-9319-node-program-environment.test.ts` holds the ends of a program: listeners, exit codes, errors that a
  listener takes, `process.exit` in a listener. 18 small programs were compared with Node 24.22.3: same lines, same end.
- Known differences: a call site has no name and no place (`util.getCallSites`), and Node's stand-in for the queue of
  `nextTick` hears of no rejection, so the runner calls a program with it unverified.
