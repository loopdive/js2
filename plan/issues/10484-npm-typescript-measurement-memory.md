---
id: 10484
title: "npm-compat: the TypeScript measurement fits on a CI runner again"
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ci
goal: npm-library-support
related: [6742, 6851, 9290, 10048, 10209, 10390, 10405, 10423]
assignee: ttraenkler/ci-main-red
---

# The TypeScript measurement runs its runner out of memory

## Problem

`Measure npm-compat (typescript)` last passed in [run 52146949981](https://github.com/loopdive/js2/actions/runs/52146949981)
(27 December 2026, 18:49 UTC, `a80bc4346`). Every later run that reached it failed, beginning with
[52169493711](https://github.com/loopdive/js2/actions/runs/52169493711) (`b33385ba7`): 12 of 12. The runner either gets a
shutdown signal or loses its connection. No job came near its limit of 350 minutes.

- All eight logs that still exist end in the performance lanes, 18 to 24 minutes after they began.
- Between the two commits, #10209 (`unsupportedCode: "throw"`) let the lanes go on after the compile. Until then they
  stopped there, so nothing ran beside the compiler's memory.
- #10405 later added a third lane, the native executable.

### Measurements

29 December 2026, `1a2fab928`, Linux x64 with 4 cores, Node 24.24, TypeScript 5.9.3, resident memory of each process
every two seconds, under a memory limit of 13.0 to 13.35 GiB for all of them.

| What | Peak | Notes |
| --- | --- | --- |
| Generator beside its children | 0.6 GiB | |
| Compile of one lane, as in CI until now | over 13.0 GiB | killed at the limit in every attempt |
| Objects alive in that compile | 9.6 GiB | and 1.6 to 4 GiB outside of V8's heap |
| Compiler process when the module is ready | 11.6 GiB | stays while the optimizer and the measurement run |
| `wasm-opt -O1` | 1.0 GiB | 23 s for 55.8 MB |
| Instantiate, check and time the operation | 2.6 GiB | with its helpers, 26 s |

A runner has 16 GB, which the system and the runner's own program share. V8 may use its full 12 GiB of heap before it
collects, and the 4 GiB outside come on top.

The runner reports no cause of its death, so that it was memory is a conclusion from these numbers and from the place in
the log. It is not a message that we have seen.

## Implementation Plan

- `scripts/lib/npm-compat-codegen.mjs`: a bounded lane compiles in a process of its own (`compileInOwnProcess`). Its
  memory is free before the optimizer starts, and the timed operation no longer shares a heap with the compiler. It
  reuses `compilePreparedBenchmark` and `childLaneFailureDiagnostic`; the worker only reads and writes files.
- The lane's process waits without blocking, so that V8 returns what it does not use (1.8 GiB fall to 0.45 GiB).
- The compile ends when less than 512 MB of memory are left. The lane then says so in its record, and the other
  measurements of the package survive. Before, the runner was lost with all of them.
- `packageEntryLimits` in `tests/dogfood/package-entry-harness.mjs`: one place for the limits of a package, for the entry
  compile and the lanes. `"tightHeap": true` in the catalog holds garbage at 15% of what is alive.

Acceptance: the dynamic lane of TypeScript gives a measured record under a limit below the memory of a runner, no
measurement is left out, and other packages keep their limits.

## Result

The dynamic lane of TypeScript, run as the generator runs it, under a limit of 13.35 GiB for all its processes:

| | Before | After |
| --- | --- | --- |
| Compile, with the lane's process | over 13.0 GiB, killed | 12.9 GiB, completed |
| From the optimizer to the last timed call | 11.6 GiB and what they need | 1.5 GiB |
| Time of the lane | none, never completed here | 1,514 s of its 2,700 s |

- The record is `measured`: the checksum agrees with Node (47), 0.39 of Node's speed, level O1. The timings are of a busy
  container; CI owns the published ones.
- The tight heap costs time: the same point of the compile came after 1,180 s and not 1,021 s.
- A lane of a small package (`ms`) took 9.9 to 12.3 s with the second process and 9.7 to 10.0 s without.
- Not run here: the whole package at once, the static lane, and a runner of GitHub.

## Left open

- The compiler itself: 9.6 GiB for one program. Half of that is plans that the acceptance derives from the finished IR
  (`program/native-string-value-demands.ts` alone 1.4 GB), beside 4.4 GB of the preparation.
- The native lane of TypeScript. Its compile for linear memory needs more than the 13.0 GiB that were available here, so
  it has no local result. On a runner it either passes or ends with a record that names the reason.
