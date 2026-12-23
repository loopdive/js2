---
id: 8203
title: "Observe saved method tags and property slots in cursor recovery tests"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: performance
sprint: current
related: [8032, 8102, 7682]
assignee: "ttraenkler/codex"
---

# Cursor proof instrumentation

At 73fe8366cc46e the #8032 scanner passes its semantic checks, then reports zero
identity hits. The diagnostic only visits value-producing blocks ending in a
call. The compiler also emits guards that save a live descriptor or check a
method tag and branch over their recovery code.

## Implementation Plan

- Recognize saved results by their branch and comparison sequences. Retain
  the value-producing probe used for array tail reads.
- Force a miss by substituting the comparison result in a diagnostic copy.
  Use one for a tag mismatch and zero for a key comparison.
- Count the success branch and entry to the continuation independently.
  Keep the original assertions for normal and displaced probes, including
  absence of observable replay, and run the scanner and array tail tests.

## Measurement context

A separate experiment on this revision bypassed 83,780 ToBoolean calls
per warm Acorn parse. The paired median changed by -1.49% across ten
groups while two identical controls differed by -1.68%. The 79-byte
increase and inconclusive timing do not justify enabling that change alone.
Only diagnostic instrumentation changes in this issue.
