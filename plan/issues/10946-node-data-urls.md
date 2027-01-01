---
id: 10946
title: "Link JavaScript data URLs in prepared Node tests"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10637, 10936, 10907]
---

# JavaScript data URLs in prepared Node tests

## Implementation Plan

- Share the command loader's URL decoding with the test runner. Preserve
  fragment identity and the original source for syntax and safety checks.
- Link static and dynamic JavaScript requests as ES modules without
  inventing filesystem paths. Report unsupported formats and requests.
- Check [the regression tests](../../tests/issue-10915-node-require-esm.test.ts) against Node and run
  both official require-module-dynamic-import cases from Node v24.24.0.

## Results

Both unchanged `test-require-module-dynamic-import-{1,2}.js` cases went
from a missing export binding at compile time to a verified pass. The
`test-require-module-implicit.js` control stayed green. Native Node
v24.24.0 and the prepared standalone runner passed all three at Node
revision `5ce7963b998f5e944b6f18def1dbe23e7e2e164d` using the
existing Node library built on `e91859e26ae11d8d64f25c6e7eef55a4a93d5193`.
The ten previous require-module graphs retained byte-identical linked
programs, dependencies and diagnostics, as did 32 other controls.

Only JavaScript data imports are covered here. The prepared runner keeps
JSON data, unresolved formats, incompatible attributes and relative
imports from data URLs unverified.
