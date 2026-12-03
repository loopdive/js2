---
id: 7749
title: "Two root-test rows refuse/abort `arguments` that #7764 (#7717) now compiles"
status: done
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7717, 7705, 7707, 7748]
---

# Main-red: `arguments` rows after #7764

## Problem

Since #7764 (#7717, the Prepared arguments object) merged, origin/main b20d5160 fails two rows (75/77):

- `tests/issue-7354-fa-function-values.test.ts` "refuses `arguments` aliasing a written parameter by name";
- `tests/issue-7579-array-literals.test.ts` "aborts arguments".

Both programs now compile and agree with node (`a = 2; arguments[0]` → 2; `arguments[0]` of `f(3)` → 3). The
expectations went stale; this is not a regression.

## Implementation Plan

Test-only. Each row becomes a node-agreement row that also checks a wrong answer fails (`agreesWithNode`, `withWrong`),
next to its siblings, with inputs that tell the cases apart: `f(1)` and `f(5, 6)` → "22"; `f(3)` and `f()` →
"3undefined". The refusal "arguments object beyond arguments.length" is still pinned by
`tests/issue-7717-prepared-computed-arguments.test.ts` and `tests/issue-7471-prepared-delete.test.ts`.
No `src/` change, so bytes are identical.

## Result

Both files: 77/77 on b20d5160 + this change.
