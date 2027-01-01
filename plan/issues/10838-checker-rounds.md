---
id: 10838
title: Verify all twelve native TypeScript checker answers before timing
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: compiler
goal: npm-library-support
related: [10650, 10668]
assignee: ttraenkler/codex
---

## Why

On `ebb6fe0c19b` the native TypeScript check-and-emit driver checks twelve
lengths and returns one complete answer. A wrong code unit in round six
can escape if the final round is correct. Reading every answer between
timed calls could move garbage collection or other work between samples.

## Implementation Plan

- Add a separate `verify` mode to `benchmarks/typescript-check-emit/native.c`.
  Reuse one UTF-16LE writer for verification and the existing final answer.
  Leave the measurement loop and training protocol intact.
- In `benchmarks/typescript-check-emit/run.mjs`, run the exact plain and
  trained executables in separate verification processes before collecting
  groups. Require twelve complete answers, correct order and exact stream
  length. Exercise this check on the small fixture too.
- In `benchmarks/typescript-check-emit/run.test.mjs`, reject same-length
  corruption confined to round six. Test surrogate pairs and truncated or
  extra output. Document the two processes and their limits in the README.

## Verification

`tests/issue-10838.test.ts` changes the high byte of an embedded NUL in
each of the twelve answers separately and checks the reported round.

On macOS arm64 with Node 25.9.0 and clang 22.1.8, the 12 default driver
tests and both Bun AOT command and build-ID tests passed. The optional
Bun executable test passed separately on Bun 1.5.0. The small native fixture with
`JS2_LLVM_JOBS=1` verified 12/12 answers for both plain and trained
programs. Each returned 96 bytes for twelve copies of `OK🌐`. Both
programs retained their timed output and JSON-only training output.

A C probe against the original driver changed just one low surrogate in
round six. The final-answer check accepted the run. The same probe with
the new driver failed verification at round six as expected. The automated
test runs this case through the real C driver and a small Wasm module.
It checks the entire stream to catch a reader repeating the final answer.

A separate full-workload check reused 17 native program objects from
`fa140b988e2` and linked the old and new C drivers at -O3 without training
the runtime again. Both preserved the timed and training formats. The
new executable produced 12/12 matching answers of 21,738 UTF-16 code
units each. The reader rejected a one-byte change in each of 12 separate
negative controls, and rejected shorter and longer streams.

This checks the same executable in a separate process. The timed process
still returns only its final answer. No speed comparison was made.
