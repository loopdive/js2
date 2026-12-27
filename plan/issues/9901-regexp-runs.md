---
id: 9901
title: "Keep adjacent RegExp backtrack positions as one run"
status: done
completed: 2026-12-27
updated: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: regexp
goal: npm-library-support
related: [9736, 9745, 9813, 9891]
---

# Keep adjacent RegExp backtrack positions as one run

On main 1bcc9532c4614 with #9579 and #9667, marked takes 17.29 µs
per document on WasmGC and 19.32 on Linear versus 2.50 and 2.48 for V8.
The three busiest programs of the earlier VM trace are assembled from
strings at startup. Optimizing literals alone cannot reach them. Repeated
choices can share an exit and unchanged captures across adjacent positions.

## Implementation Plan

- Represent the newest alternative in regexp-vm-bodies.ts by its first
  and last positions. Extend only in the current direction at the same
  target, before any write to captures or progress. Preserve all exits.
- Share the class predicate between ordinary dispatch and the scan. A
  class with one interval can compare the unit to its bounds directly.
  Keep the end sentinel outside even negated classes and use the existing
  search for zero or multiple intervals.
- Reuse the same backtracking logic after a snapshot, through stack growth
  and across reverse scans. Keep legacy emission unchanged. Test exact
  capture restoration, step limits and both engine linkage modes.
- Compare uninstrumented full marked operations at O4 on both backends
  against #9667, direct Wasm and native V8. Count materialized frames
  separately. Check dynamic HTML and the selected RegExp test262 files.
- Quality criterion: one path to advance a range after restoration, with
  the existing spill and budget rules. No special cases for npm patterns.

## Results

The Prepared VM scans consecutive greedy one-unit loops. A loop reaches
the same split after a unit either directly or through one jump. The scan
charges two or three VM steps per complete repetition. If a cycle does
not fit, normal dispatch resumes at the first uncharged instruction.
The stored range visits each exit in backtracking order, including in
lookbehind. A frame adds one i32 for its first position. The existing
snapshot logic protects all positions together. The linear retry engine
uses the same Prepared frame type. The direct emitter retains its layout.
The two scanning paths share the same single-interval class test.

A diagnostic exposed the outer WasmGC stack pool after a search on
32,768 copies of a followed by b. For five greedy forward patterns
including `^(a*)ab$` and `^(.*)aab$`, capacity dropped from 32,768
slots to the initial 64. Both builds agreed with Node on all indices.
The lookbehind control stayed at 64 outer slots. This measures capacity
in selected searches, not total memory for a package.

Full warm marked 18.0.2 operations on Node 25.9.0, µs/document.
Compare c8e02c8019a04 with this change on the same main 1bcc9532c4614.
Two processes reversed the module order. Each measured 32 paired
batches per backend. The short case uses the repository workload and
440 calls per batch. The longer case uses 11 calls per batch with a
heading and three paragraphs containing links and emphasis. Both use
the same dynamic comment and seed 4381. Separate HTML comparisons
check all eleven input variations on each backend.

| Input | Target | Parent | Change | V8 | Direct | Faster pairs | Paired time saved |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Short | WasmGC | 17.140 | 17.109 | 2.484 | 438.675 | 37/64 | 0.94% |
| Short | Linear | 19.273 | 19.104 | 2.474 | 484.770 | 30/64 | −0.65% |
| Longer | WasmGC | 344.879 | 339.011 | 57.000 | 3131.129 | 35/64 | 1.10% |
| Longer | Linear | 386.189 | 359.157 | 55.883 | 3136.881 | 60/64 | 6.78% |

Only the longer Linear comparison improved in both orders (6.69% and
6.98%). Paired percentages are medians of batch ratios. Column medians
are independent. No clear win for the other three comparisons. The
short empty calls took 3.20 µs on WasmGC and 2.88 µs on Linear per
batch. The longer ones took 1.59 and 2.75 µs. A trial that checked
lookahead masks before saving a split had no clear advantage and was
removed.

Short workload. Compiler and O4 are single builds. Module construction,
initialization and first operation are medians over 12 fresh processes.
V8 first operation follows import. No clear cold speedup.

| Target | Compiler s | O4 s | Wasm compile ms | Init ms | First ms | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC parent | 10.20 | 1.66 | 1.69 | 2.28 | 12.95 | 1,032,830 |
| WasmGC change | 7.40 | 1.36 | 1.63 | 2.23 | 12.93 | 1,033,083 |
| Linear parent | 7.11 | 1.81 | 1.01 | 0.46 | 9.68 | 1,385,181 |
| Linear change | 6.77 | 1.47 | 1.00 | 0.46 | 9.64 | 1,385,707 |
| Direct Wasm | 5.86 with O4 | included | 3.17 | 24.56 | 19.32 | 1,243,081 |
| Native JS | — | — | — | — | 5.12 | — |

The change adds 253 bytes on WasmGC and 526 on Linear on both inputs.
