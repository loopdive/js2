---
id: 9192
title: "Names may hold letters of Unicode 16 and 17"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: frontend
goal: ir-full-coverage
sprint: current
related: [9062]
---

# #9192 — Letters newer than TypeScript's tables

## Problem

`class C { #𐥀; }` is refused with "Invalid character". TypeScript 5's tables of the characters a name may hold are older
than Unicode 16. ECMAScript asks for the latest Unicode version (§12.7). 16 test262 files fail for this on the IR path,
standalone, measured on main `28c6ba0ef` on 2026-12-25: 8 with private names (ES2022) and 8 with variables.

## Implementation Plan

- New leaf `src/checker/newer-identifier-letters.ts`, called by `parseUserSource`, the one place that parses a user
  source. It parses each unknown letter as a stand-in of the same length (`ª` for a letter, `·` for a mark, in the
  spelling of an escape where the text has one) and then gives the names their own spelling and the file its own text.
- Positions stay the same, so nothing after the parse has to know about it. TypeScript's own check still says which
  character may start a name.
- The engine that runs the compiler says which letters exist (`\p{ID_Start}`, `\p{ID_Continue}`), so there is no table
  to keep current. Node 24 and 25 know Unicode 17.
- A stand-in outside a name (string, template, regular expression, comment) goes back before the parse that counts.

Acceptance: names with such letters agree with node as variables, properties, private names, function names and in
`toString()`; a mark still starts no name; a text without such a letter is parsed as before.

## Result

- The 16 files pass, and so do the 16 files of Unicode 15 and 15.1 beside them.
- `tests/issue-9192-newer-identifier-letters.test.ts` compares with node and checks positions, strings and refusals.
- Not changed: texts of `eval` and `Function`, which another parse reads.
