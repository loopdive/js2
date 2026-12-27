---
id: 10061
title: "Nested code and fixed parts as numbers, so that another thread can read Wasm code"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: codegen
goal: performance
parent: 9375
depends_on: [10043]
related: [9375, 9908, 9963, 10007, 10030, 10043]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10061 — Nested code and fixed parts as numbers, so that another thread can read Wasm code

Seventh part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

`PackedCode` keeps a block, a loop, an `if`, a `try_table` and each call with marks as an instruction object of its own,
with JavaScript arrays for the numbers of its lists and for where each list starts and ends. These objects also hold the
whole code that they were packed from. A worker cannot read any of that without a copy of all of it.

## Implementation Plan

- Where a list starts and ends, and which lists a row has, are columns of 32-bit words (`word-memory.ts`) like the rows.
- What two words cannot say of an instruction is its fixed part: the instruction with empty lists and without its
  position. `src/wasm/physical/fixed-parts.ts` holds them, those with nested code each different one once, and a row names
  it by number. It is plain data and small, so a worker gets a copy.
- `kept(row)` keeps its meaning for the steps; the encoder asks the code whether a list is empty, not the instruction.
- Acceptance: same bytes in both backends, no slower. Quality: one new module with one concern.

## Result (2026-12-27)

Acorn, Node 24, two pairs of builds in turn on a busy machine, in ms:

| Part | Before | After |
| --- | --- | --- |
| Writing the columns | 86, 132 | 123, 124 |
| Function objects and tail calls | 150, 183 | 124, 134 |
| Sharing locals, GC form | 102, 129 | 97, 105 |
| Start ahead of time | 525, 505 | 474, 460 |
| Together | 863, 949 | 818, 823 |

Acorn has 39,439 such instructions and 2,109 fixed parts (counted in `numberOf`, on this branch). Finding the number of a
fixed part costs time where the columns are written; the steps behind it have less to copy.

Same bytes: Acorn, the 805 programs of `scripts/prepared-byte-identity.mts`, and 28 builds for linear memory and with
host services, with and without a source map.
