---
id: 10317
title: "Keep O4 and the trained profile when Binaryen repeats its BrOn diagnostic"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: bug
area: compiler
goal: performance
related: [6742, 8977]
---

## Problem

The profile stage of two Acorn correctness builds on 28 December
2026 emitted two identical lines rejecting BrOn in Flatten. A single
line permits one O4 retry. With two lines the npm driver stepped down
to O2 and the benchmark rejected the result.

## Implementation Plan

Use the existing wasmOptFailure decoder in src/optimize.ts to
recognize one or more exact BrOn lines before shortening stderr for
display. Keep the existing retry, deadline and receipt. Preserve
failures at other levels and in mixed output. Share the profile
fixture in the branch hint tests and check the emitted direction.
Keep the optimizer round smaller and avoid another retry path.

## Results

The regression in tests/issue-8977-static-branch-hints.test.ts failed
before the change. The profile, optimization
budget and inlining suites passed all 117 tests. They check the exact
npm warning, the emitted direction, the O4 restriction and rejection
of mixed diagnostics, including a long line dropped from the display.

The local Acorn 8.16.0 correctness build used esbuild and Axios for
training. The npm driver verified O4 and profiled O4 with only Flatten
omitted. Before and after optimization, all 23 ASTs, 41,890 tokens,
two API checks, three input changes and 361 mutation checks matched.
This verifies the optimizer level and output. It does not measure a
runtime gain.
