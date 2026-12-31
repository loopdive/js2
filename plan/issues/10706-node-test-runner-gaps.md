---
id: 10706
title: "The runner of Node's own tests gives a program its outputs and all keys it reads"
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

# The runner of Node's own tests gives a program its outputs and all keys it reads

`scripts/node-tests/run.mts` failed files for what the runner lacks, not js2:

- `not provided: process.write`: a program without a system had no `process.stdout.write`. The reporters of `node:test`
  write there, and 35 files of `test/parallel` do so themselves.
- `ENOENT … fixtures/keys/rsa_public.pem`: a program gets the fixtures that its source names in the call. 78 files compute
  the name, most of them of `tls` and `crypto`.

## Implementation Plan

- `scripts/node-lib/runtime/printed.js`: `write` for both outputs. The program prints whole lines, as the runner reads
  lines; the rest comes at the end. A WASI command keeps its real outputs (`wasi/process/output.js`).
- `scripts/node-tests/given-files.mts`: where a test computes the name of a key, it gets each key that its source spells.
  The reading of literals, which stood there once per use, is one function.

## Acceptance criteria

- `tests/issue-10706-node-test-runner-gaps.test.ts`: lines, the rest, callbacks, and which keys a test gets.
- What passed before passes.
