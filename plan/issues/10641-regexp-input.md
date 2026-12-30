---
id: 10641
title: Read the current input unit only when a regular expression step needs it
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: runtime
goal: performance
related: [10636, 10583, 10038]
assignee: ttraenkler/codex-astra-regexp-units
---

## Reproduction

The backtracking interpreter reads a code unit even when the next
instruction only saves a capture boundary. Matching two nested empty
captures against a nonempty string reads the subject seven times in
the interpreter on each memory model.

## Implementation

Group the five consuming instructions around a single directional
read. The capture shortcut checks its following instruction and the
remaining step budget before peeking at a literal. Anchors and other
assertions continue to select their own neighbours. Preserve the
original instruction order for the interpreter with eager frames.

## Verification

Count reads inside the interpreter for both empty captures and a
consuming character class. Compare forward and backward captures,
folded and Unicode matches, backreferences and input boundaries with
the reference results on both targets.

Both empty-capture tests observed seven reads before and none after.
The consuming controls still read the subject. All 154 tests in 17
files passed. In a separate count over two invocations of the Markdown
driver, the interpreter read 34,866,400 units instead of 46,740,720.

On baeabebf67, twelve paired groups of the Markdown driver saved
0.90% native, 1.50% linear and 1.26% GC time at the median. The
parser control was flat on native and linear. Across 40 groups of
the schema control, native time was 0.31% higher, linear 0.18%
lower and GC 0.07% higher. A small native cost there remains possible.
