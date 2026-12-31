---
id: 9964
title: "The support check finds all units in one pass, and freezing the program is quicker"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7380, 7704, 8679, 9931, 9942]
assignee: "ttraenkler/claude-large-bundles"
---

# #9964 — The support check finds all units in one pass, and freezing the program is quicker

## Problem

Profiles of 2026-12-27 of a bundle of 1 MB and of the same bundle cut to 618 KB, on `831b99785` with #9931 and #9942
(394 s and 195 s, Node 24). The time grows as the output does, but two steps stand out:

- `assertIrRuntimeSupport` takes 4.9 s of its own, against 0.2 s in the smaller bundle: for each function that formats a
  number it copied and searched the list of all units.
- `freezePreparedIrRuntimeValue` takes 15.4 s. It asks each property for its descriptor and each array for its keys, only
  to refuse accessors, which no producer of prepared data makes.

## Implementation Plan

- `assertIrRuntimeSupport` (`src/ir/program/runtime-support.ts`) finds the units of all owners in one pass.
- `forEachPart` (`src/ir/program/data.ts`) walks what the freezer walks. It refuses accessors only with the self-checks on,
  as `isNonDataObject` beside it already does for its costly part (#7380): tests and CI run them.

Acceptance: same bytes for the proving programs and Acorn; the tests of prepared data and formatter support.

## Result

Profile of 2026-12-27 of the 1 MB bundle with this change on `eb07acfab` (470 s, a larger output) against the one above:
`assertIrRuntimeSupport` with what it calls 6.3 -> 1.3 s, freezing 15.4 -> 13.5 s. The bundle cut to 618 KB shows no
difference between single runs (292 and 298 s), as the first cost only appears in large programs.

Tried and dropped: finding the names of the global object once for all searches of `namesBesideGlobalObject` saves 0.7 of
10.4 s. #9970 takes the part that costs.
