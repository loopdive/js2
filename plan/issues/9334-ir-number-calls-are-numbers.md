---
id: 9334
title: "IR: a typed entry that answers Number(f(n)) brings the dynamic values into the module"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: XS
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: number-types
es_edition: multi
goal: ir-full-coverage
related: [9018, 9065, 9270]
assignee: "ttraenkler/claude-number-types"
origin: "Regression of #9018, reported by the loop values lane on 2026-12-25"
---

# #9334 — `Number(f(n))` in a typed entry makes the module 50 times larger

## Problem

`typedEntryProgram`, which builds the benchmark modules, wraps a JavaScript module in
`export function run(p0: number): number { return Number(f(p0)); }`. Since #9018 the entry's own types are hints, so the
result of `run` must be proven. Measured on 2026-12-25 with #9270 (standalone, O3), against the main before #9018:

| program                                   | before #9018 | #9270 |
| ----------------------------------------- | -----------: | ----: |
| a loop over `s = s + i`                   |           73 | 4,103 |
| a loop that fills and reads an array      |          365 | 4,430 |
| an entry that answers `Number(1) + f(n)`  |          121 | 4,150 |

Four tests of `tests/issue-8667-counter-ranges.test.ts` fail on main for the same reason.

Two gaps in the proof of `src/ir/functions/number-parameters.ts`:

1. It does not know that the built-in `Number` answers a number. The object flow does, but it reads one file only, and
   that is the JavaScript module here.
2. It looks a called function up without following the import, so the result of a function of another module is unknown.

## Implementation Plan

- `callIsNumber`: a call of the unchanged built-in `Number` (`pristineBuiltinGlobal`) is a number.
- `declarationOf` follows an import or export alias, as `callsInSight` does, by one helper (`declarationRead`). Imports
  are read-only, so the writes in the declaring module are all writes.
- `missing-element-uses.ts` uses `calledFunction` in place of its own copy of that lookup.

Acceptance: the three programs have their old sizes, the four tests pass, and programs with a `Number` of their own, or one
that another module overwrites, answer what Node answers on both backends. Quality: no new module, one lookup less.

## Result

The three programs have 73, 365 and 121 bytes again. Following the import also makes other programs smaller than they
were before #9018: `h(f(n))` with `f` re-exported through two modules went from 28,670 to 538 bytes (standalone).

Not covered, wrong before this change as well: in a module that itself replaces a built-in (`globalThis.Number = …`) behind
an entry that only passes values, the object flow (`analysis/object-flow`) takes `Number(x)` for the built-in. Found by the
review; it needs its own issue.
