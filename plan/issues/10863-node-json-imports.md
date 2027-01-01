---
id: 10863
title: "Share JSON imports with the prepared Node runner's CommonJS cache"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10409, 10851]
---

# JSON requests from Node tests

## Implementation Plan

- Compare the unchanged v24.24.0 test-esm-import-attributes cases 1, 2,
  3 and identity on native Node and in the prepared survey. The identity
  case also installs a custom resolver. Keep it as a negative control.
- Use the compiler's requestedType and the existing file graph for static
  and bounded dynamic JSON imports. Link a single default-only ES module
  per file to the CommonJS cache and preserve lazy evaluation.
- Check alias identity, re-exports, CommonJS, computed calls, invalid
  options and missing attributes in tests/issue-10409-node-es-modules.test.ts.
  Check existing linked programs and graph cost against the parent.
  Do not change the pinned corpus or the survey's pass criteria.
