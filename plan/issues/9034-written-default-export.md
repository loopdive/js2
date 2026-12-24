---
id: 9034
title: "`export default x` keeps its value when the module writes `x`"
status: done
assignee: ttraenkler/npm-corpus
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [8093, 8163, 8974]
origin: "lodash-es (`_getTag.js`) on the Prepared path"
---

# #9034 — `export default x` of a written `x`

## Problem

`export default x` evaluates `x` once (§16.2.3.7). TypeScript makes the export an alias of the variable, so every reader
followed later writes. The Prepared path refused such a read by name ("whose binding is written"). `lodash-es` replaces
`getTag` before it exports it, so none of its modules that use `getTag` compiled.

## Implementation Plan

- `src/checker/written-default-export.ts` (new): when a parsed module may write the name after the statement, the edit
  machinery of #8930 (`source-edits.ts`) puts the name in parentheses. `export default (x)` is an expression, which
  #8974 already gives a home of its own. Nothing else has to know.
- `prepared-import-refusals.ts`: the refusal goes, with its use of the write index.

Code quality: no new arm in planning or lowering; one refusal less.

Acceptance: `tests/issue-9034-written-default-export.test.ts` agrees with Node, live `export { x as default }` included.

## Result

All cases agree with Node. A module without such a write is parsed as before.

Not covered: a module on or reached from an import cycle. It is refused by name, as every read of a default expression is
there.
