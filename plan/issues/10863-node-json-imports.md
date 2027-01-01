---
id: 10863
title: "Share JSON imports with the prepared Node runner's CommonJS cache"
status: done
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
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

## Result

Static declarations, re-exports and import expressions now use the same
format check. The runner delegates attribute parsing to requestedType and
uses one typed ES namespace per real file. Its default export comes from
the existing CommonJS JSON factory on evaluation. There is no second JSON
parser or second cache of JSON values. Computed calls forward the options
object with the original argument.

The new graph regression failed on the parent. Seven focused tests passed
afterwards, including native and prepared execution for cache identity,
lazy loading, URL aliases and imports made inside a CommonJS wrapper.
Twenty existing static ES and dynamic ES/CommonJS controls kept identical
serialized programs and diagnostics. Median thread CPU for the batch was
8.58 ms before and 7.81 ms after (31 alternating pairs, local measurement).

Native Node v24.24.0 passed all four pinned originals. The parent runner
refused all four during compilation. See the PR for the repeat measurement.
Custom resolve hooks, arbitrary options and URL query strings are separate
work. The published survey remains unchanged.
