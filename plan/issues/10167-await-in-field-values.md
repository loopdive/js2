---
id: 10167
title: "`await` in the value of a class field and in the functions of a module"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: medium
goal: conformance
related: [10096]
---

# #10167 — `await` in field values

## Problem

Three staging files of test262 fail: `sm/fields/await-identifier-script.js`, `sm/fields/await-identifier-module-3.js` and
`sm/module/await-restricted-nested.js`. The early errors take the value of a class field for code of the async function
around the class. The grammar parses it without [Await] (§15.7 FieldDefinition), so in a script `x = await` reads a
variable and `x = await 1` is an error. In a Module `await` is no name at all (§13.1.1), also in a plain function.

## Implementation Plan

- `src/compiler/early-errors/predicates.ts`: `isFieldInitializer` is a boundary for `isInsideAsyncFunction`, next to the
  functions and static blocks. The two equal branches of that function become one.
- `misplaced-await.ts` and `module-rules.ts` ask the same predicate.
- Acceptance: the three files pass, and no other file of test262 with the word `await` gets another early error.

## Result

2026-12-27: the three files pass. `detectEarlyErrors` over all 2,907 files of test262 with the word `await` answers the same
as before but for four files, all of `sm/fields` and `sm/module`; the fourth keeps one of its two messages.

What stays of the small staging files: `sm/strict/10.4.2.js` fails in Node too where the harness is one script with the test,
as here; `sm/extensions/recursion.js` catches a stack overflow, which is no exception of WebAssembly;
`sm/regress/regress-610026.js` evaluates a text of 4 MB, and `sm/expressions/destructuring-array-default-simple.js` several
hundred texts of the harness, more than `src/ir/eval/reached-texts.ts` lets into one program.
