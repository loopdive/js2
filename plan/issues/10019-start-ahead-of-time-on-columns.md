---
id: 10019
title: "The start ahead of time works on the columns of a module's code"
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
related: [9375, 9963, 9986, 10007]
assignee: "ttraenkler/claude-wasm-columns"
---

# #10019 — The start ahead of time works on the columns of a module's code

Fourth part of issue 9963, which keeps Wasm code in columns of numbers up to the binary.

## Problem

A program's top-level code runs while compiling. For that, the module's code is copied three times as instruction
objects: once with a limit on its steps, once without the setups that are done, once with the new numbers of the
globals. For Acorn the start takes 0.8 to 0.9 s of 24 s, of which the engine needs about half.

## Implementation Plan

- `prepared-lowering.ts` writes the code into a `PackedCode` before the start instead of behind it. Linear memory does
  the same in `lowerToLinearMemory`.
- `withStepLimit` changes a copy of the columns: charges in front of lists, calls in front of the counted operations.
- `withoutFinishedSetups` and `LiveCode` read rows. Both serve WasmGC and linear memory, so both backends change at once
  and there is no second version for instruction objects.
- `withObjects` empties the lists that nothing reaches any more, and gives the globals their new numbers in place.
- `PackedCode` gets what this needs: `copy`, `walk`, `keepOnly`, `prepend`, `instruction`.
- Acceptance: same bytes in both backends, and the start takes less time. Quality: one version of each step.

## Result (2026-12-27)

Acorn on Node 24, four cores with other work on them, three pairs of builds in turn, in ms:

| Part | Instruction objects | Columns |
| --- | --- | --- |
| Writing the columns | part of the long texts | 90, 131, 101 |
| Start ahead of time | 715, 767, 951 | 472, 653, 612 |
| Long texts | 143, 90, 117 | 12, 13, 15 |
| Sum | 858, 857, 1068 | 574, 797, 728 |

So the mean is 0.93 before and 0.70 s now. The whole build takes 26 to 32 s here and scatters more than that.

With host services the start's columns went through instruction objects once more; `trappingOnServices` works on columns,
too, so this detour is gone.

Same bytes: Acorn, the 805 programs of `scripts/prepared-byte-identity.mts`, and 28 builds for linear memory and with
host services, with and without a source map, which is the same, too.
