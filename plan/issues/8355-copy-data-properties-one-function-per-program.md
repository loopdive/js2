---
id: 8355
title: "CopyDataProperties as one function per program instead of one copy per site"
status: ready
created: 2026-12-21
updated: 2026-12-21
priority: low
horizon: s
feasibility: medium
task_type: performance
area: ir
language_feature: object-rest-spread
goal: ir-full-coverage
sprint: current
related: [8334]
---

# CopyDataProperties as one function per program

Found by the review of #8334: `emitCopyDataProperties` (`src/ir/objects/copy-data-properties.ts`) writes the whole
operation at each spread and each object rest. The reviewer measured about 4 KB of Wasm per additional spread; that
figure is the reviewer's and has not been re-measured here.

It was left inline in #8334 because the Prepared path has no mechanism yet for a front-end helper that is itself IR:
the legalization helpers (`HELPER_ALGORITHMS`) each write one realm operation at the call site, and the operation
needs four of them in a loop with user-observable calls between them (a getter, a proxy trap).

## Implementation Plan

Measure first: the per-site size on current main, and how many test262 and benchmark programs hold more than one
site. Then emit the operation once per program as a synthesized IR function `(target, source, excludedKeys)` that the
sites call, with the excluded keys passed as a realm array. The site code in `emitCopyDataProperties` becomes that
function's body; no second implementation.

Acceptance: a program with N sites holds one copy of the loop; the files of #8334 keep their verdicts; the synthesized
function goes through the same legalization as user functions, with no special case in the backend.
