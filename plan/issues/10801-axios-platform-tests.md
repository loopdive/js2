---
id: 10801
title: "The last two selected tests of axios run, compiled for Node"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: test
area: testing
language_feature: node-builtins
goal: npm-library-support
sprint: current
related: [10778]
---

# The last two selected tests of axios run, compiled for Node

On the npm page axios passed 229 of its 231 selected tests. `tests/unit/platform.test.js` failed with "called value is
not a function": the suite compiled it for a page, where js2 has no `crypto`, and it loads `form-data`, which requires
`http`, `https` and `fs`.

## Implementation Plan

- Since issue 10778 a program for Node can load these modules. List the file in `nodePlatformFiles` of the pin.
- The compile worker gets `DOGFOOD_PRIVATE_FS`: `fs` needs a file system of the program's own.
- Node's network library takes longer to compile than the 4 minutes of the other files: 15 minutes for the two files.

## Test Results

2026-12-31, four cores: `platform.test.js` passes 2 of 2 (483 s, 19.9 MB), `estimateDataURLDecodedBytes.test.js` 5 of 5.
