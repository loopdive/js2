---
id: 10047
title: "Reserve space for nested instructions when reading a packed function"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
horizon: s
sprint: current
related: [9853, 9908, 9983]
---

# Space for a packed function

On bde7709b, the full jsdom entry exhausted the 12 GiB heap after 835 s. Stylelint exceeded the 900 s
compile budget. The compiler repeatedly reads nested instructions into shared buffers. The reader reserves
one row and one operand per outer instruction and no nested buffers. Growing the instruction table copies
eight columns. Other live columns in a shared buffer can keep the discarded rows in memory.

## Implementation Plan

- In `src/ir/packed/read-function.ts`, separate the initial capacity calculation from `readFunction`.
  Count instruction rows, nested buffers and operands, including the uses of each terminator. Use the
  existing instruction field descriptions and traversal helpers. Keep one source of truth for instruction
  kinds and one writer for the column contents. Later edits must still be able to add rows.
- Extend `tests/issue-9853-packed-functions.test.ts` with the existing nested fixture, empty arms and block
  terminators. Check initial capacities, operand order and unchanged round trips. Run the tests for growth,
  definitions and range analysis too.
- Measure both flat and nested functions. Compare live column contents, bytes of retained buffers and CPU
  time separately. Use the CSS tokenizer shared by jsdom and Stylelint to check the effect during the
  compiler's numeric passes. Verify the emitted Wasm against the same source and options. Distinguish this
  component measurement from the budget for either complete package.

## Measurements

On Node 25.9.0, 400 functions containing 130,000 instructions in nested buffers held 17,039,360 bytes
of distinct backing buffers before the change and 5,767,168 afterwards. For 128,000 flat instructions
the figures were 6,815,744 and 5,242,880 bytes. The used rows had identical hashes. Unpacking returned
the original functions. In 12 balanced rounds of 80 functions, median CPU time on the reader's thread
went from 26.15 to 26.84 ms for nested functions and from 23.60 to 23.86 ms for flat ones.
Counting fields by hand to avoid temporary lists took 30.70 and 24.81 ms respectively.

The prototype on f723a4f compiled a wrapper around @csstools/css-tokenizer 4.0.0, a dependency of both
packages. With a 640 MiB old-space limit, the sum of heap used and array buffer bytes after collection
at the end of function preparation fell from 661,985,124 to 623,436,504. With 896 MiB and no probes,
peak RSS fell from 922,160 to 881,216 KiB. Both runs emitted the same valid 1,600,727-byte Wasm module.
They took 85 and 142 seconds under varying machine load. The extra traversal can cost CPU time.
These component measurements leave the budgets for the two full packages open.

## Verification

On b2c8ec65867594 all 24 focused tests from #9853, #9908, #9797 and #9983
passed. The two capacity assertions failed on the old reader. Repeating the
buffer measurements with the final helper preserved the row digests and the
buffer byte counts. The prototype's two validated modules both had SHA-256
`bc37140220e933bae0a888951249c9a95317298f0bd287b88a51970b82180ce0`.
