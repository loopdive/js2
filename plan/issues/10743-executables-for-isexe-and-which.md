---
id: 10743
title: "npm page: isexe and which fail because their probes run without a file system"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
feasibility: easy
reasoning_effort: low
task_type: test
area: dogfood
goal: npm-library-support
related: [10244, 10253, 10292]
---

# Give the probes of isexe and which something to execute

## Problem

On the npm page of 2026-12-31 (15:48Z) `isexe` answers 1 of 3 operations like Node and `which` traps as it is loaded.
Both look at files: `isexe` asks for the mode of one, `which` looks for a command in a directory. Their probes compile
without `privateFs`, so a call of `statSync` is code that js2 does not support and throws. In Node the same probes find
the programs of the machine.

## Implementation Plan

- `tests/dogfood/popular/operations.mjs`: both probes get the file system in memory (`privateNodeSpec`) and name the
  programs that their Node side finds on the machine, `/bin/sh` and `/bin/ls`.
- `tests/dogfood/npm-compat-perf-specs.mjs`: the driver makes these files with the right to be executed. The guest files
  of `privateFs` hold text only.
- `which` gets its directory as an option and looks for `sh` and `ls`, which every Unix has in `/bin`. Before it looked
  for `node` and `npm` in the `PATH` of the machine, which a program in memory does not have.
- `scripts/lib/npm-compat-limits.mjs`: both get the time of the other packages with Node's file modules.

### Acceptance criteria

- Both packages answer all three operations like Node on the page's own path.
- Quality: one helper for both probes; no change for the other packages.

## Result

Run of 2026-12-31 with `scripts/generate-npm-compat-report.mjs --only NAME --perf-only --lane standalone-dynamic`: `isexe`
and `which` answer 3 of 3 operations like Node. The drivers of the other 73 packages are the same text as before. The
three kinds of imports of a driver are one list now instead of texts with line breaks of their own.
