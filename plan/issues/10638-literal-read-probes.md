---
id: 10638
title: Reuse the initial hash for the first literal property probe
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9496, 10590]
assignee: ttraenkler/codex-astra-runtime-calls
---

## Reproduction

The literal reader checks the first slot of an ordinary table before
trying the general reader. It casts the key and loads its hash even
though the compiler already knows which literal the call uses. The
first slot alone answers over 61 million of 85 million reads across
two calls in a validation program.

## Implementation

Return the existing hash instruction from the literal decoder. Keep it
in one immutable word in the key's place. Both readers mask the hash
to the length of the live table. Only the first uses the initial hint.
An unknown initializer offers slot zero. The reader always checks key
identity, the tombstone bit and descriptor kind before returning data.
The general reader still checks collisions, accessors and prototypes.

## Verification

The wide record test changes the hint on a copy of the emitted module.
At least 100 more reads reach the general reader and the output stays
the same. The eight related suites cover deletion, changed prototypes,
symbols, getters, proxies and live tables on both memory layouts.

On two full workloads the optimized linear reader shrank from 157 to
135 bytes and its native arm64 body from 39 to 32 instructions. The
number of general reads did not change. The additional word per key
increased the full linear modules by 4,495 and 10,647 bytes.
