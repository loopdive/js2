---
id: 10197
title: "RegExp: a search skips places also where the pattern begins with something that fits most units"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: regexp
goal: npm-library-support
sprint: current
---

# #10197 — RegExp windows behind a lead

## Problem

A search with a compiled pattern looks at the last unit of a window first and skips the whole window where no match has
that unit (#9152). The window began at the first place of a match. `/(^|[^\\])"\\\/Date\((-?[0-9]+)\)\\\/"/g` begins with
anything but a backslash, so it had no window, and every place of the text was a full attempt: 36 % of Octane's RegExp.

## Implementation Plan

- `searchWindow` (`regexp-direct/program-flow.ts`) collects what fits at each of the first places once (`unitsByPlace`),
  and takes the first lead behind which a window skips enough (`bestWindow`, the choice of #9152 unchanged).
- `skipWindows` (`regexp-direct/matcher-body.ts`) looks `lead` units further. Behind a lead, a place that is no match goes
  back to the window, as the first unit alone excludes little.
- **Acceptance.** Random patterns and texts agree with Node; patterns that had a window keep it; no second analysis.

## Result

Milliseconds per run, WasmGC, Node 22, 2026-12-27, minimum of two interleaved runs: Octane's RegExp 48.5 before, 30.6
with this change. The module grows by 0.5 %.

99 patterns times 3 sets of flags times 40 random texts give what Node gives. Each of three wrong distances makes that
test fail.

The other RegExp test files fail in the same rows as on main.
