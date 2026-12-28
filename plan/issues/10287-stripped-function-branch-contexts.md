---
id: 10287
title: "Reuse branch directions across stripped builds of the same program"
status: in-review
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
area: ir
goal: performance
related: [7682, 9752, 10284]
---

# #10287 — Reuse branch directions across stripped builds of the same program

## Problem

The context profile for stripped Wasm combines votes from short opcode
sequences. It cannot distinguish two branches with the same nearby
instructions in otherwise different functions. A profile from an earlier
build of the same application can carry more information.

## Implementation Plan

- Move the opcode context rules out of src/emit/branch-hints.ts into
  src/emit/branch-contexts.ts. Reuse the branch sites, profile checks,
  decoder and final metadata writer. Keep the four-vote aggregate policy
  as the default. Keep the existing named transforms independent.
- Allow trainWasmBranchContexts to retain anonymous, whole-function
  directions when the caller opts into matching related builds. Index
  each side by the full decoded opcode sequence. Duplicate input rows or
  duplicate destination functions fall back to aggregate votes. An
  explicit abstention in a unique row vetoes a prediction, including
  an all-null row from duplicates collapsed by the named recorder.
- Opcode equality ignores immediates, types and destinations. Use it
  only for a hint. Preserve every executable byte and both outcomes.
  Do not carry names or any authority to copy or remove code.
- Test uniqueness, ambiguity on each side, missing evidence, null vetoes,
  malformed directions and existing profiles. Keep the new lookup linear
  in decoded program size and avoid indexing branchless functions.
- Check the regular optimizer on a stripped target and compare the emitted
  bytes against the independent experiment. Measure profile storage and
  output size. Pair warm Acorn parses with duplicate controls against
  the aggregate policy and stock V8. Train on esbuild and Axios only.
  Check the separate AST, token and mutation drivers.

## Results

The optional matchFunctions flag keeps directions by anonymous opcode
sequence. Both maps use the same duplicate check. Named transformations
still require their own evidence. The default profile and the untrained
compiler stay unchanged. Serializing the extra 701 training entries as
JSON pairs took 1,056,168 bytes in addition to 197,556 bytes of votes.
This data stays on the build host.

Train the npm Acorn driver with esbuild and Axios, then pass the result
of trainWasmBranchContexts(profile, { matchFunctions: true }) as
wasmBranchContexts to optimizeBinaryAsync at the same O4 settings.
Compare with the default training policy. The uninstrumented driver
received the complete, unchanged Acorn 8.16.0 module at runtime.
Each of eight groups used two fresh processes per variant in balanced
order on ARM64 with Node 26.15.1. Each process warmed up for 72 parses,
discarded 16 two-parse blocks and measured 16 more. The table shows
medians in ms and paired wall time relative to V8.

| Target | Policy | Wall | MAD | Thread CPU | Time / V8 | Hints | Bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original | Stock V8 | 7.215 | 0.037 | 7.049 | 1.000 | | |
| Original | Votes | 13.104 | 0.160 | 12.821 | 1.833 | 11,032 | 1,161,344 |
| Original | Match functions | 11.693 | 0.140 | 11.478 | 1.621 | 2,685 | 1,127,529 |
| Changed | Stock V8 | 6.676 | 0.144 | 6.603 | 1.000 | | |
| Changed | Votes | 11.768 | 0.251 | 11.654 | 1.743 | 11,077 | 1,163,211 |
| Changed | Match functions | 10.797 | 0.302 | 10.698 | 1.604 | 3,521 | 1,132,599 |

The changed target includes two pending compiler changes to exercise
transfer across builds. Compare policies within each group. Paired
wall time fell 10.20% on the original and 8.15% on the changed target
(MAD 1.26 and 1.09 percentage points). Thread CPU fell 9.89% and 8.20%.
All eight groups improved in both runs. Identical Wasm controls differed
by at most 1.70% in paired medians. V8 controls differed by 2.37% and
6.20%, limiting precision of the overall factors. Removing the hints
restored identical executable bytes within each target.

The regular optimizer reproduced the measured modules. A separate
driver matched 23 ASTs, 41,890 tokens including EOF, two API cases,
three input replacements and 361 mutations at each of raw, O4, O4 with
votes and O4 with function matching. The four previously unsupported
Object.setPrototypeOf cases remain outside that mutation count.
Review led to stricter validation of malformed counts and direction
vectors and direct checks of both hint values at shifted offsets.
