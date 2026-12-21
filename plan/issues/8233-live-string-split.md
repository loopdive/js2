---
id: 8233
title: "Dispatch String.prototype.split through the live separator protocol"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7369, 7934, 8219]
assignee: "ttraenkler/codex"
---


# Live separator protocol in Standalone IR

The presence of Symbol in a script used to reject every split with a
separator during legalization. In particular this prevented a splitter
from receiving the original receiver and limit before conversion.

## Implementation

- After RequireObjectCoercible, look up the well-known key once on an
  object separator. Keep the existing guards for omitted realm properties.
  Primitive separators skip the lookup.
- Pass the original receiver and limit, including an explicit undefined
  when absent. Bind this to the separator and return the callback result.
  Throw TypeError for a present non-callable value.
- Use ordinary string splitting for nullish methods. Keep the guarded
  RegExp implementation for scripts without observable symbol protocols.
  The missing intrinsic RegExp prototype splitter is a separate task.

## Verification

On ea766f19e88d4 with Test262 b363f29d3c43 the twelve focused cases
improved from 2 to 9 verified IR passes. Together with #8219 at
6252dd1f54ab6 the limit conversion case also passed, covering all eight
ES2015 String split protocol failures in the reference list. The eval
and BigInt cases remained unsupported. No passing case was lost.
