---
id: 9839
title: "Inline hot call chains after outlining cold arms"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 8430, 8461]
---

## Implementation Plan

Use one call trainer and one frame copier for both stages. After the
existing cold split, count residual direct calls in the two training
workloads. Only consider the hottest edges relative to the busiest
remaining site, with a tighter growth budget and a minimum reuse per byte.
An optional list in the branch profile names offsets in that split binary.

Reuse src/emit/hot-calls.ts for validation, label handling, frame reset
and bounded copying. Preserve the order of predictions for nested copies.
Share cold arm selection between training and application in
src/emit/branch-hints.ts. Keep the existing result when the profile
lacks the new sites or the target cannot be rewritten.

Check hint order, malformed inputs, frame and result semantics, size
limits and a held-out warm self-parse. Compare native code, dynamic work
and timing against the ordinary profile and identical control copies.
Require the same exact ASTs, tokens, API and mutation results.
## Results

Six calls qualified in the runtime-input Acorn 8.16.0 build. The warm
self-parse ran 935,245 direct calls, down from 1,104,845. Dynamic Wasm
operations rose from 162,435,994 to 164,053,309, mostly local traffic.
The profiled module grew from 1,670,651 to 1,686,029 bytes. The raw and
unprofiled O3 modules were byte-identical to their respective controls.

Two sets of ten paired groups compared uninstrumented O3 with external
profiles against Stock V8 on the same ARM64 Node 26.15.1 host. The
first measured a 1.90% wall reduction, with a 1.81% difference between
identical candidate copies. Rotating startup order as well as sample
order gave a 1.82% reduction (MAD 1.07 points) and 1.84% less thread
CPU. In that run the copies differed by 0.11% and 0.02% in wall time.
Median wall times were 6.008 ms before, 5.886 ms after and 3.360 ms
for Stock V8. The paired ratio was 1.746×. Only esbuild and Axios
trained the profiles.

Larger budgets removed more calls but increased native code and stack
traffic. The broad exploratory variant ran 2.47% slower. Limit the
second stage to eligible targets with sustained use in both workloads.
A vector frame that cannot be copied no longer sets the threshold.

All 33 focused tests passed. Raw, O3 and profiled O3 each matched 23
ASTs, 41,890 tokens including EOF, two APIs and 522 mutations.
