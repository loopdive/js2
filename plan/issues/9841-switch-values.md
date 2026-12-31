---
id: 9841
title: "Share object guards across value-producing module switches"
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
related: [7682, 9839]
---

## Implementation Plan

Extend src/backend/wasmgc/program/module-field-switch.ts where the
module read and identity helper are already known. Recognize i32 results
and explicit local forwarding in the lowered comparison chain. Reuse
the read matcher and original conditional arms. Replace the separate
hit-and-jump reconstruction with one emitter for both result forms.
Keep local writes and the final default. Do not move an observable read,
call or store. The first unproven descriptor must fall back before
performing any observable work. Preserve the subject across the chain.

Require one receiver test and one live payload check per row, regardless
of result form. Use the existing neutral module fixture to compare
executions on hits, defaults, aliasing and late misses. Reject unproven
forwarding, side effects and changed subjects. Inspect actual generated
code, check raw and optimized parse results and measure warm runtime,
thread CPU and code size with and without the separate inlining change.

## Results

The previous matcher skipped both the 17 and 20 case chains in the
runtime-input Acorn 8.16.0 program. With a profile trained on esbuild
and Axios, the new matcher removed 51,530 calls to the module identity
helper. Direct calls across the parse fell from 1,104,845 to 1,024,939
and reference tests from 5,204,088 to 5,105,972. The profiled binary
grew 3,137 bytes. The paired median wall reduction of 1.06% was within
the 1.09% difference between identical control copies.

Combining the switch with post-outline inlining from issue 9839
reduced paired wall time by 3.42% and thread CPU by 3.49% relative
to the original profile. Nine rotated groups all favored the combination.
The warm median was 6.019 ms versus 3.505 ms for V8, paired 1.643×
with MAD 0.089. The inline-only comparison gave 2.21% lower wall
time with the switch. In ten separate groups the reduction was 2.15%.

Raw, O3 and profiled O3 each matched 23 ASTs, 41,890 tokens including
EOF, two API checks and 522 mutations. The combined profile also passed.
The neutral module fixtures cover both branch forms, forwarded locals,
subject and operand aliases, changed payloads, defaults and late misses.
