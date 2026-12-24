---
id: 9062
title: "Prepared path: await in a method's computed name, and await of an object literal in several statements, are valid"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: frontend
goal: ir-full-coverage
sprint: current
related: [6491, 8722]
---

# #9062 — Valid `await`s that are reported as syntax errors

## Problem

Seven ES2022 test262 files are refused with a syntax error for valid modules (CI run of `cbb0964c`, 2026-12-24):

1. `class C { [await 9]() {} }` (4 files). The name of an element is code of what holds the element (§15.4, §15.7), but
   both TypeScript and our own early error look at the element's function, which is not async. An `async` method in a
   function that is not async had the opposite error: `async [await 9]() {}` was accepted there.
2. `export let x = await { f() {} }; export const y = await { f() {} };` (3 files). TypeScript parses a module with a
   top-level `await` twice, and keeps errors of its first parse, which read `await` as a name.

## Implementation Plan

1. `outsideElementNames` (`early-errors/predicates.ts`) goes from an `await` out of the computed names that evaluate it;
   the early errors of `await` (`misplaced-await.ts`) ask their questions from there. `isInsideAnyFunction` was a copy of `isInsideFunction` and
   goes away, and the list of function kinds, written out four times, becomes `hasFunctionCode`.
2. `parseUserSource`, which already repairs the statements of that second parse (#8722), drops errors that mark no node
   of the final tree, and gives the `await`s in names the flag the second parse gives the others.

Acceptance: the forms agree with node; every invalid neighbour is still refused; no test262 file is lost; the repair of
the parse stays in one place.

## Result

Measured on 2026-12-24, on top of the branch of #9046:

- The seven files pass. Of 120 test262 files (class names, top-level `await`, and 60 negative ones that mention `await`),
  none that passed in the CI run of `cbb0964c` is lost.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as before.
- `tests/issue-9062-valid-awaits.test.ts` compares the valid forms with node and checks that their invalid neighbours are
  still refused. Twelve more texts with a real syntax error after two such statements keep it.
- Not changed: `await (x)` in a method's name is still parsed as a call.
