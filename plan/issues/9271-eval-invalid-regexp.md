---
id: 9271
title: "Prepared path: an eval text with an invalid regular expression literal does not compile"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: low
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
es_edition: ES2018
goal: ir-full-coverage
sprint: current
related: [8134, 8281]
---

# #9271 — Regular expression literals in the static check of an eval text

## Problem

`eval("/(?<a\uD801>.)/")` throws a SyntaxError before the text runs (§13.2.7.1, an early error). TypeScript's parser
does not validate a pattern or its flags, and the check of eval texts did not either, so the call had no plan and the
file did not compile (`literals/regexp/named-groups/invalid-lone-surrogate-groupname.js`, ES2018).

## Implementation Plan

- `isValidRegExpLiteralText` (`src/shared/regexp-static.ts`): the check that the early errors of a whole file already
  made, moved next to `parseRegExpLiteralText`, whose split it repeated.
- `scriptOnlyEarlyError` (`src/frontend/eval/script.ts`) asks it for each literal, so the site throws. The check that
  the legacy fold shares is left alone, and with it that path's output.

## Acceptance criteria

- The file passes, no other file is lost, and the bytes of the 805 comparison programs stay the same.

## Result

- The file passes. `tests/issue-9271-eval-invalid-regexp.test.ts` compares six calls with Node, direct and indirect.
