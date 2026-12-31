---
id: 10643
title: Reuse the primitive absence proof at compact field predicates
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: performance
area: ir
goal: performance
related: [10615, 10585, 7983]
assignee: ttraenkler/codex-astra-loop-reads
---

## Implementation Plan

A field used as a predicate can be read from either a record or a primitive.
The slot check already handles the record. A primitive still calls the full
reader to discover that neither prototype has the property.

Share the existing two-bucket proof between that reader and the failed
slot probe. Select at most eight literal reads immediately followed by a
call feeding a conditional. This is a size heuristic. The predicate still
runs on the exact value and the proof is independent of the callee.

Normalize once after rejecting objects. Use only a nonzero hash from a
canonical immutable key. Test the live maps again on each read and check
the parent against the terminal realm root. If the proof fails, call the
getter with the normalized base and the original receiver. Objects retain
the fused reader. Keep forced misses and shared bodies on their old paths.

## Verification

A separate instrumented module counts early exits. The test changes both
prototype tables, forces a bucket collision, calls back into the reader
from a getter and checks exceptions. Both projections agree with the
reference. Four existing structural checks also failed on 42449cbf5e.
They now verify the two inlined constructor calls and the five distinct
receiver prologues. All 107 tests across eight files passed.

For a parser with recursive tree traversal, emitting the proof at every
slot added 126,846 bytes to the linear module. Limiting it to predicates
kept the benefit with two sites and 808 additional bytes. In 16 paired
groups the median reduction in warm time was 2.24% for Linear (14/16)
and 2.18% for WasmGC (15/16). Native saved 0.83% without a profile and
2.52% with external profiles (both 13/16). Native size increased by
80 and 55,440 bytes respectively. A separate markup parser produced
identical binaries for all three targets.
