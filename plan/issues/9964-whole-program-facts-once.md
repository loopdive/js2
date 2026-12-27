---
id: 9964
title: "Facts about the whole program are worked out once, and freezing it is quicker"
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

# #9964 — Facts about the whole program are worked out once, and freezing it is quicker

## Problem

Profiles of 2026-12-27 of a bundle of 1 MB and of the same bundle cut to 618 KB, on `831b99785` with #9931 and #9942
(393 s and 195 s, Node 24). The time grows as the output does, but a few steps stand out:

- `assertIrRuntimeSupport` takes 4.9 s of its own, against 0.2 s in the smaller bundle: for each function that formats a
  number it copied and searched the list of all units.
- `namesBesideGlobalObject` takes 10.4 s. Each of its two or three searches first looks through the program again for the
  names that may hold the global object.
- `freezePreparedIrRuntimeValue` takes 15.4 s. It asks each property for its descriptor and each array for its keys, only
  to refuse accessors, which no producer of prepared data makes.

## Implementation Plan

- `assertIrRuntimeSupport` (`src/ir/program/runtime-support.ts`) finds the units of all owners in one pass.
- `globalObjectNameSearch` (before: `namesBesideGlobalObject`; `src/ir/realm/global-names-by-key.ts`) gives a search. `builtinGlobalFacts` uses one for all
  its questions.
- `forEachPart` (`src/ir/program/data.ts`) walks what the freezer walks. It refuses accessors only with the self-checks on,
  as `isNonDataObject` beside it already does for its costly part (#7380): tests and CI run them.

Acceptance: same bytes for the proving programs and Acorn; the tests of prepared data, formatter support and global names.

## Result

