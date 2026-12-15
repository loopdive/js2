---
id: 8006
title: "Carry the native property key type through Prepared descriptor storage"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7735, 7780, 7821, 7997, 8003]
assignee: "ttraenkler/codex"
---

# Carry key identity through storage

## Evidence

On 15 December 2026 the full Prepared Acorn 8.16.0 self-parse at [PR 8076](https://github.com/loopdive/js2/pull/8076) head `f9a5a310c66c` ran 1,012,421 ordinary lookups. Of these, 714,307 returned at the validated slot. Three counted warm parses agreed. The installed key of every real entry is a WasmGC string or symbol. Today an immutable `anyref` field forgets that fact, so even an exact hit casts it back into the equality hierarchy. Private sentinels and mapped argument cells also use this storage, with a null key.

Across four separate processes on ARM64 Node 25.9.0, 12.47% of 30,815 CPU samples ended in the fused reader and 8.91% in the ordinary finder. The optimized Wasm SHA-256 was `25b0845c1f9c9fcabbe81ccf369d47386705464d4fef755b5f9498e9b9e436a6`. These shares cover the whole functions. They do not measure the cost of casts.

## Implementation Plan

1. Preserve the immutable canonical key as nullable `eqref` throughout the native Prepared descriptor. Type each producer, including private null sentinels. Keep the compatibility layout and its instructions unchanged.
2. Remove redundant checks on the stored key. Preserve the actual query check, descriptor flags, collision walk, string contents and symbol comparisons. A different reference cannot prove inequality.
3. Exercise native declarations, synthetic entries, mapped arguments, compact records and materialization, symbols, string wrappers, collisions, deletion and growth. Verify host output and compare individual verdicts across affected editions.
4. Compare the same unchanged parser against the original compiler, an identical control, the historical direct module and V8. Separate compile, startup, parse, memory and module size. Inspect the emitted code and test composition with the other property changes.
