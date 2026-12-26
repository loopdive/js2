---
id: 9763
title: "Share call sites across WasmGC receiver layout planning"
status: in-review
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
related: [7682, 9747, 9758]
---

## Implementation Plan

In receiver-layout.ts, record calls, tail calls and escaped function references during the existing
structural writer check. Use that ordered list for helpers, writes, paired
groups and copies. Keep operand positions so a shared operation never
borrows another arm's key. Discard the list before rewriting the bodies.
Collect parameter writes alongside own-property probes.

Compare complete standalone Acorn binaries, time the planning phase and
check the existing receiver and descriptor tests. Keep the separate proof
checks after lowering. The aim here is cheaper compilation.

## Results

The receiver helper, setter, group and copy planners now visit the indexed
calls in their original order. This replaces 1,874 + 288 + 288 + 1,874 full
function inspections on Acorn 8.16.0 with visits to the relevant positions.
The method reader uses the shared instruction walker. Setter keys use the
same lazy literal resolver as record reads. Helper planning collects
parameter writes while it matches the probes.

On Node 26.15.1, three alternating pairs in fresh processes timed the work
from receiver prologue planning through copy reservations. Median elapsed
time fell from 97.2 to 67.2 ms and thread CPU from 96.5 to 66.9 ms. Total
compile times overlap. These are measurements of the compiler only.

After syncing with main, standalone Acorn output matched the parent byte
for byte both raw (1,844,605 bytes) and at O3 (1,654,489 bytes). The corpus
driver matched 23 ASTs, 41,890 tokens including EOF and two API cases.
Both trees passed 35 of the 38 assertions in 13 focused suites. The same
three tests failed in both, for nested cursor reuse, the receiver prologue
and scanner lookahead. No assertion was changed.
