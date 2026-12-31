---
id: 10706
title: "The runner of Node's own tests gives a program its outputs and the keys it reads"
status: done
completed: 2026-12-31
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: medium
horizon: s
feasibility: easy
task_type: test
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 9717]
---

# The runner of Node's own tests gives a program its outputs and the keys it reads

`scripts/node-tests/run.mts` failed files for what the runner lacks, not js2:

- `not provided: process.write`: a program without a system had no `process.stdout.write`. The reporters of `node:test`
  write there, and 35 files of `test/parallel` do so themselves.
- `ENOENT … fixtures/keys/rsa_public.pem`: a program gets the fixtures that its source names in the call. 78 files compute
  the name, most of them of `tls` and `crypto`.
- `not provided: the module '…/fixtures/aead-vectors.js'`: 39 files load a script with `require(fixtures.path('…'))`.

## Implementation Plan

- `scripts/node-lib/runtime/printed.js`: `write` for both outputs. The program prints whole lines, as the runner reads
  lines; the rest comes at the end. A WASI command keeps its real outputs (`wasi/process/output.js`).
- `scripts/node-tests/given-files.mts`: where a test computes the name of a key, it gets the whole folder `keys` (about
  270 files, 280 KB).
- `scripts/node-tests/source-facts.mts`: `fixtures.path` with literals names a file as a literal does.

## Limits

- `write` of bytes needs `buffer` in the program, which every test that loads `test/common` has. A character whose bytes
  come in two writes is lost, and `console.log` after a write without a line's end prints first.
- A script that cannot be parsed (`fixtures/syntax/bad_syntax.js`) now refuses the program of the test that wants to see it
  fail, which failed before as well.

## Acceptance criteria

- `tests/issue-10706-node-test-runner-gaps.test.ts`: lines, the rest, callbacks, which keys a test gets, and which
  scripts it loads.
- What passed before passes.
