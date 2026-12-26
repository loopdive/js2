---
id: 9645
title: "A RegExp that begins with a common unit is tried at every place of the text"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
goal: performance
related: [8988, 9152, 9564]
assignee: "ttraenkler/cold-start"
---

# #9645 — Windows behind the lead of a pattern

## Problem

One pattern, `/(^|[^\\])\"\\\/Qngr\((-?[0-9]+)\)\\\/\"/g`, takes 34 % of Octane's regexp once it is warm (V8's sampling profiler,
main 848c0a7520 with #9564, 2026-12-26). The search skips places by a window (#9152), but only where every unit of a match
is rare. This pattern may begin with any unit but a backslash, so it had no window and was tried at each place.

## Implementation Plan

- `searchWindow` in `src/runtime/wasmgc/values/regexp-direct/program-flow.ts` takes windows that leave out up to three
  units at the start of a match, the lead. Where the last unit of such a window cannot belong to a match behind its lead,
  all places but the last ones, as many as the lead is long, are ruled out: the `stride`.
- The matcher goes on by the stride instead of the size. Nothing else in it changes, and a pattern without a lead keeps
  its window.
- Accepted when the direct matcher finds what the interpreter finds with the match at every place of a window, and the
  benchmark is faster.

## Result

Octane's regexp as WasmGC module, median of 21 fresh Node 25.9 processes in turns, 2026-12-26, in ms:

| | V8 | before | after |
| --- | ---: | ---: | ---: |
| load, start and first run | 48.3 | 201.0 | 174.1 |
| fifth run | 11.5 | 51.7 | 34.1 |

The module grows by 107 bytes. What is left is spread out: making the matches of `exec` and `replace` comes first.
