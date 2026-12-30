---
id: 10629
title: Compare wide nonnegative counters with a rounded parameter
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

A masked index in a loop with a numeric parameter as its upper bound
still uses the general Number conversion on 1f4adbe5fb. IntegerRanges
already bounds the counter, but comparing it with an unknown parameter
keeps it in f64. The existing test for the bound passed through two
helpers in issue-9163 also fails on that revision.

- Use the existing loop access, slot, range and index facts in
  src/ir/analysis/wide-values.ts. Keep the existing proof for computing
  a counter as i64. For a strict comparison with a function parameter,
  require a nonnegative counter that cannot be NaN.
- In src/ir/passes/widen-integers.ts share the existing entry buffer
  and comparison emission. For integer i, i < n means i < ceil(n).
  Saturation at either signed 64-bit endpoint is outside the safe integer
  range. Converting NaN to zero rejects every admitted counter.
- Check emitted operations and run examples on both backends. Compare
  the same JavaScript on the parent, the change, Node and compiled Bun.

## Selection after the control runs

Converting only the low word in narrow-integers.ts gave no clear gain
in 36 pairs per case. Inspection of the compiled program showed that
the small-bound copy of the loop already uses i32. Changing the limit
in that copy slowed two of three loops. Both experiments were dropped.

Moving the comparison of the wide counter to integers helped loops
with a trailing test. On two masked reads in loops with an existing
narrow copy, converting the shared limit on entry cost 2.1% and 1.3%
in the paired median. Restrict the optimization for a shared parameter
to counters that also feed a direct index conversion. Leave the pass
that creates the two copies and both backends unchanged.

## Result

The comparison now reuses the ordinary wide comparison and its NaN
handling. One lookup chooses the relation. The test for an unknown
upper bound in issue-7683 now supplies its argument at runtime. It checks
the strict test with fractions, NaN and the smallest positive number
and keeps a separate f64 check for an inclusive bound.

On 0cc9b40156, two million iterations of the masked sum with a trailing
test took 0.120 ms instead of 1.193 ms in the median. It used ARM64
vector additions and beat Node 24 and compiled Bun 1.5 in all 40 groups.
Three loops reading arrays with a trailing test took 9.0% to 22.0% less
time in the paired median and stayed behind both engines. Three for
loops retained identical ARM64 instructions. An ESLint build ran at
the same time. Both checksums matched in all 1,120 processes.

All 233 tests in the 14 targeted suites passed on both integer passes,
including the existing bound passed through two helpers.
