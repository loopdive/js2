---
id: 9853
title: "The clean-up round works on a function as columns of numbers"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
related: [9375, 9544, 9807, 9820, 8538]
assignee: "ttraenkler/claude-incremental-rebuild"
---

# #9853 — The clean-up round works on a function as columns of numbers

A child of [9375](9375-rebuild-only-what-changed.md). The project lead decided on 2026-12-26 to convert the middle end to
this form, one group of passes at a time. This is the first group and the foundation of the others.

## Problem

An IR function is a tree of objects that no pass may change. A pass that changes one operand makes a new instruction, a
new buffer and a new block for everything around it, and each pass collects its facts in maps from value to object. The
time goes into walking, hashing and garbage collection and hardly into decisions.

A trial on 2026-12-26 replayed all 1,747 calls of value reuse and dead code of an Acorn build: 660 ms with objects, 99 ms
with columns of numbers that are changed in place, the same results. Reading a function into the columns costs about
0.4 µs per instruction, so the passes that run one after another have to share one reading.

## Implementation Plan

New directory `src/ir/packed/`, which imports no pass:

- `packed-function.ts`: `PackedFunction`, a function as columns of 32-bit numbers. An instruction is a place in the
  columns: its fixed part, result, operands, buffers, and the next instruction of its buffer. The object it was read from
  stays beside it, so `unpacked()` answers the same objects for all that did not change.
- `fixed-parts.ts`: `FixedParts` gives one number to all that an instruction says beside operands, buffers and identity
  (`result`, `site`, `alloc`), and answers from a table what passes ask about it. The functions of a program share it.
- `edits.ts`: dropping an instruction, linking buffers, leaving out blocks, renaming operands.
- `value-numbers.ts`: a scoped table from a list of numbers to a value, for value reuse.
- `onPacked` (in `reading.ts` since [9868](9868-one-reading-per-function.md)): runs a change on one function; the entry of
  the passes that are called alone.

The four passes of the clean-up round change a `PackedFunction` in place and answer whether they did: `foldConstants`,
`reuseValues`, `dropDeadCode`, `joinBlocks`. `cleanUp` reads a function once for all its rounds. `constantFold`,
`gvnCore`, `deadCode` and `simplifyCFG` stay as entries for one pass.

What this removes: `renumber-blocks.ts`, the text key of value reuse (the fixed part replaces it), the copies of all
memory states at each branch (`MemoryVersions` keeps a log to go back), and a map from value to instruction in each pass.
`dominanceOfGraph` is the part of `computeDominance` that needs no IR.

### Acceptance

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn have the same bytes as before.
- The clean-up is faster in a fresh build.
- Code quality: the packed form imports no pass, each pass has one implementation, and no fact about an instruction kind
  is listed twice: the table of fixed parts asks the predicates of `src/ir/analysis`.

## Result

2026-12-26, against `59b09226d`:

- 805 of 805 programs give the same output, and Acorn has the same bytes.
- Acorn, builds 2 to 4 of a process, two processes of each version taken in turns on 4 cores, medians:

| What             | Before | After  |
| ---------------- | ------ | ------ |
| Clean-up rounds  | 0.89 s | 0.71 s |
| Whole middle end | 4.6 s  | 4.3 s  |
| Whole build      | 21.1 s | 20.6 s |

- The whole build scatters by 2 s in both versions.
- What is left of the clean-up is mostly reading a function into the columns and handing it back, once per call. It goes
  away between passes that share a reading, so the next groups gain more than this one.
- 9,000 random functions (3,500 more after the review), each through every pass of the old and the new code (branches, loops, `try`, joins,
  generators, allocation sites): the same functions, the same retired sites, the same counters, and the same object where
  nothing changed.

### Not covered

- The other passes of the middle end still work on objects. Next are value ranges, narrowing, slots and inlining.
- Threads: the columns can lie in shared memory. That pays once more passes than the clean-up use them.
