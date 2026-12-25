---
id: 9172
title: "A string longer than V8's longest stops the program instead of a RangeError"
status: done
sprint: current
created: 2026-12-24
completed: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: runtime
language_feature: string
goal: ir-full-coverage
related: [7442, 9038, 9135]
test: tests/issue-9172-longest-string.test.ts
---

# #9172 — the longest string

## Problem

`"a".repeat(2 ** 29)` ends the program with the trap "requested new array is too
large". js2's limit for a string was 2^30 code units, and V8 allocates no i16
array longer than 536,870,899 (measured on Node 22.24.0). Between the two, a
program could not catch the error. V8's own strings end at 536,870,888
(`buffer.constants.MAX_STRING_LENGTH`), where Node throws
`RangeError: Invalid string length`. Node's `test-buffer-constants` checks this.

## Implementation Plan

- `src/ir/core/string-runtime.ts`: `NATIVE_STRING_MAX_LENGTH` becomes V8's limit.
  `repeat`, `padStart`, `padEnd` and the Uint8Array texts already read this one
  constant, so nothing else changes.
- Left out: a text that grows by `+` past the limit. The rope holds it, and
  flattening it stops the program as before.

## Result

`tests/issue-9172-longest-string.test.ts` fails on main (a text longer than Node allows, or the trap) and agrees with
Node now.
