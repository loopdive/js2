---
id: 7761
title: "Reject missing statement expressions after parser recovery"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: compiler
goal: core-semantics
related: [537, 4621]
---

TypeScript can recover a statement by inserting a zero-width AST node where
JavaScript requires a real condition, statement, or operand. The compiler
tolerates TS1109 because it also occurs on valid JavaScript syntax. Global
promotion of TS1109 would reject valid programs.

## Implementation plan

Place the existing switch, case, and parenthesized-expression checks together
with rules for a missing `if` condition or consequent, a missing `for` initializer
without the required separator, and a missing operand in an unambiguous
operator position. Use the existing zero-width parser node test and frontend
rejection path. Keep TS1109 recovery for shapes outside these rules. An omitted
`for` component has no AST node and continues to be legal.

## Evidence

- On clean upstream `47053a918`, the pinned Test262 `b363f29d` census contains
  459 files with raw TS1109. The official runner scores 374 and excludes the
  same 85 proposal or staging files in each lane. All 459 callbacks settle.
  A structural scan outside TS1109 finds two more originals with TS1005.
  Both remain verified parser negatives in a separate replay.
- Required Prepared standalone moves from 312/374 to 331/374. All 19 new passes
  are genuine frontend parse negatives. Fourteen are in the ES5 catalog, and
  five are later tests of a line terminator before the star of `yield*`. No
  verdict regresses and every other refusal signature stays the same. Eight
  original HTML-comment tests retain their pre-existing execution failures
  on this clean projection. Separate positive runtime witnesses pass.
- Node 25.9.0 with lazy parsing disabled checks 882 Script, strict Script, and
  Module goal pairs for the 459 sources. None of the 65 V8-accepted files gets
  a new diagnostic. This includes Annex B HTML comments and contextual
  `await` or `let` syntax that legitimately triggers parser recovery.
  Existing unrelated diagnostics on contextual syntax keep their behavior.
- Five positive script witnesses execute on V8 and Required Prepared standalone,
  including HTML comment open and close markers. The witness binaries are
  identical before and after in Prepared, JS-host and direct standalone.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `19c0d91cb5` (2026-12-07).
