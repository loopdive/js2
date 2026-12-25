---
id: 9163
title: "A counter that no test bounds is computed as an f64"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arithmetic
goal: ir-full-coverage
sprint: current
related: [8892, 8963, 8964]
---

# #9163 — a counter that no test bounds is computed as an f64

## Problem

A compressor writes to `COMP[op++]` until its input ends. Nothing tests `op`, so its range has no upper end, and #8964 computes only
integers that f64 holds exactly as an i64. `op` stays an f64: each `op++` waits for an f64 sum, and each access asks whether the number is an
integer and converts it. The function returns `op`, and the decompressor counts up to it, so that loop has an f64 counter as well.

## Implementation Plan

- `src/ir/analysis/loop-growth.ts` already multiplies what a pass adds to a variable by the number of passes, where a test of another
  variable limits them. Without such a test, 2^48 passes are the limit: at one per nanosecond they take three days. The counter then ends far
  below 2^53, as an integer that f64 holds exactly.
- `src/ir/analysis/program-ranges.ts`: a smaller range is followed through six arguments and results in a row, so that a counter that one
  function returns has a range as the parameter of the next one. Only the readers of a place that got smaller are asked again.
- `src/ir/analysis/wide-values.ts`: a variable that a loop writes may be an i64 although something outside of the loops takes it as a
  number, since that is one conversion. A parameter that always is an exact integer is there as an i64 too, if a loop reads it.
- `src/ir/passes/widen-integers.ts` converts a number where a block hands it on or an arm answers it, and a parameter at the start of the
  function.
- No change of the selector, of the front end or of a backend.

## Acceptance criteria

1. The loops in the tests over a counter without a bound have no f64, unless they read it as a fraction.
2. Such counters answer as Node does on both backends when they are returned, handed to a function, divided or stored.
3. lz77-codec is faster than V8, and btree-index, sha256-merkle, raytracer and nbody-sim do not get slower.
4. Code quality: the limit of the passes is one more case of the existing growth, and no analysis is added.

## Result (2026-12-24)

Time on linear memory compared with V8 running the same JavaScript, each in processes of its own, median of five in turn. "Before" is the
branch of #8964.

| Program | Before | Now |
| --- | --- | --- |
| lz77-codec | 1.09 | 0.86 |

The modules of btree-index, sha256-merkle, raytracer and nbody-sim do not change by a byte. #8964 has 0.68 and
0.90 for lz77-codec: it ran all modules in one process, where V8 took longer for the JavaScript.

## Tests

`tests/issue-9163-counters-without-a-bound.test.ts`: six loops over such counters as i64, three that keep an f64, and 20 programs against the JS
engine on both backends. 300 random programs with such counters answer as Node does.

## Review

A review with fresh context found that the first version was not fit to merge. What it found is fixed and has a test, unless it says otherwise:

- `-n`, `n % 7`, `!n` or `"ab".charCodeAt(n)` behind the loop did not compile or took the low 32 bits of the counter. Only a conversion that asks
  for those bits takes them now.
- An arm of a choice that answers the counter converted it in front of the branch.
- The last round of `ProgramRanges` made places smaller without asking their readers again.
- A function that gets integers past int32 and has no loop converted each of them, and took up to seven times as long. Only a parameter that a
  loop reads is converted now. No test covers that, since nothing but the time changes.
- Of eight deliberate mistakes tried again, the tests notice all but that one.
