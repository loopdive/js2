---
id: 9293
title: "The Unicode category table is made in one scan instead of thirty"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [9081, 9263]
---

# The Unicode category table is made in one scan instead of thirty

The runtime's RegExp compiler carries the General_Category of every code point. `generalCategorySpans` asked the host for each of the
30 categories on its own, and each question scans all 1.1 million code points. That took 0.85 to 0.95 s in every process that compiles
a program with a RegExp made at run time, or a program on a compiled library, which has the whole runtime.

## Implementation Plan

- `src/shared/contracts/regexp-unicode-ranges.ts`: a code point has one category, so one pattern with a group for each category
  finds all runs in one scan. `hostUnicodeClassRanges` stays as it is for single classes.
- Both read the same `codePointTexts`, which replaces the loop that built the long text.

## Result

2026-12-25, Node 22, 4 cores, three builds each, whole command through `tsx` with `--ir -O0`:

| | before | after |
|---|---|---|
| `generalCategorySpans` alone | 851 and 939 ms | 81 and 84 ms |
| a program with `new RegExp` of a computed text | 5.6 to 5.9 s | 5.2 to 5.5 s |
| a program on the stored console library (#9263) | 9.1 to 9.4 s | 8.1 to 10.0 s, median 8.5 s |

A program without a run-time RegExp does not make the table and takes as long as before.

## Acceptance criteria

- [x] The table equals the one from a scan for each category (`tests/issue-9293-unicode-category-pass.test.ts`)
- [x] All 805 proving programs give the same bytes as main
- [x] Code quality: one function yields the code points for both uses
