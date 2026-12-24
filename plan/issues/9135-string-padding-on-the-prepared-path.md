---
id: 9135
title: "padStart and padEnd on the Prepared path"
status: done
completed: 2026-12-24
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
language_feature: string-methods
goal: ir-full-coverage
parent: 8896
related: [8903, 7351]
assignee: "ttraenkler/claude-legacy-removal"
origin: "Coordination PR 8775, 2026-12-24: split out of #8903, because the last two Temporal files need only padStart"
---

# #9135: `padStart` and `padEnd` on the Prepared path

## Problem

The realm of the Prepared path knows both methods by name only, so a call aborts. Two Temporal files of ES2026
(`Duration/prototype/total/precision-exact-mathematical-values-6.js` and `-7.js`) fail for that alone. PR 8952 (#8903)
has the methods, but waits for two large pull requests.

## Implementation Plan

Taken out of #8903 unchanged, so that its branch merges without a decision:

- `src/ir/program/dynamic-string-pad.ts` (new): StringPaddingBuiltinsImpl (§22.1.3.17.1) for both methods, built from the
  realm's `repeat`, substring and concatenation. No new runtime function.
- Rows in `string-method-algorithms.ts` and in the realm's list of String.prototype algorithms.
- Shared with `repeat` instead of copied: the test against the longest string (`withinStringLimit`), and the conversion
  of a count or position the call may not pass (`argumentNumber`, which `codePointAt` uses too).

**Acceptance:** all files under `String/prototype/padStart` and `padEnd` that need no more than the method pass; the
byte-identity programs that use neither method are unchanged; no second copy of the length test or the conversion.
