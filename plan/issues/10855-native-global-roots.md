---
id: 10855
title: Lower repeated native global root updates as ordered loops
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: compiler
goal: npm-library-support
related: [9375, 10549, 10838]
assignee: ttraenkler/codex
layer-budget-allow-output:
  count: 82
  reason: "2027-01-01: Ordered global updates need a recognizer, a counted LLVM body and a table of addresses. Existing scalar lowering remains necessary for short, throwing and thread-local sequences. Cache owners must be reconstructed with their tables, and both build modes share the implementation. The dispatcher shrinks by one code line."
---

## Problem

The archived TypeScript checker build 418 used five LLVM loops for
4,082 global updates. In the static checker on fa140b988e2 the same
class of work is expanded one update at a time. Five long runs there
account for 4,093 updates. This is a build and code size opportunity.
A change in warm checking time is an open question.

## Implementation Plan

Restore the isolated native mechanism with the later cache correction
from the local 447 integration. Recognize long contiguous sequences of
get, nonthrowing direct unary integer call and set of the same mutable
global. Preserve order and repeated addresses. Load a value only on
its own turn. Retain the original path for everything else, including
thread-local globals and programs sharing library instances.

Keep one implementation for fresh and incremental compilation. When
earlier runs disappear or move, regenerate the owners of auxiliary
tables so unchanged bodies cannot refer to stale symbols.

Quality criterion. Keep decoding out of the instruction dispatcher.
Use the current calling convention, global naming, unit partitioner
and snapshot infrastructure. Test the cutoff, negative cases, emitted
code, native behavior, and identical LLVM after incremental changes.
Compare output size separately from execution and compilation time.

## Verification

- `tests/global-walks.test.ts` checks the cutoff, multiple targets,
  multi-byte indices, i32 and i64 calls, changing and repeated roots,
  exceptions, split unit references and worker and library exclusions.
  Three programs ran the same assertions in V8 and native code.
- `tests/issue-9375-command-bodies.test.ts` removes the earlier table
  and compares the rebuilt LLVM to a fresh translation.
- On 2027-01-01 the static TypeScript 5.9.3 checker Wasm from fa140b988e2
  was lowered for the collector alone with and without this change on
  1f04a92fd0c2. The baseline matched the archived definition. Five
  sequences of 166, 3,220, 606, 64 and 37 updates moved to loops.
  The LLVM text went from 716,824 bytes to 172,195 including the
  helpers and address tables. These are local text sizes. No claim
  about end-to-end speed, binary size or training time follows.
