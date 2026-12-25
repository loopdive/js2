---
id: 9307
title: "Prepared path: a program may assign to the bare name of a built-in global"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8679, 8762]
---

# #9307 — `Object = 12`

## Problem

#8762 made `globalThis.Object = 12` work on the Prepared path: the built-in is an ordinary property of the global object
in such a program. The bare form was left open. On main 93452ab2b (2026-12-25) `Object = 12` does not compile:
`identifier "Object" is not in scope`. Three ES5 files of test262 need it: `built-ins/global/10.2.1.1.3-4-22.js` and
`-27.js`, and `built-ins/Object/getOwnPropertyNames/15.2.3.4-2-4.js`.

## Implementation Plan

- `builtin-global-binding.ts`: a built-in the program writes under its bare name is `live`, as one written by a member
  is. Its reads, calls and `typeof` then ask the global object, all of it #8762's.
- `identifier-read.ts`: `namesGlobalProperty` answers, for the three kinds of write in `from-ast.ts` (assignment,
  compound, `++`) and for a read, whether the name is a property of the global object. A name that
  `unboundGlobalName` calls `"global-object"` is one.
- `script-property-reference.ts`: `putScriptProperty` is the one PutValue of such a name. Presence is asked before the
  read (§6.2.5.5) and, in strict code, before the write (§6.2.5.6); compound writes did not ask the second time.
- Acceptance: the three files pass; none of the files that write a built-in's name or a global is lost; a program agrees
  with node or stops. Code quality: one predicate in place of four equal conditions, no new resolver method, plan field
  or runtime function.

## Limits

- A global function (`parseInt = 12`) is refused by name, as before: the realm holds it under another rule
  (`HELD_GLOBALS`).
- `Number++` on the built-in itself stops at run time: the text of a built-in function is not modelled.

## Result

Measured on 2026-12-25 with 124 related files of test262 on the standalone Prepared path, against the rows of all files
at main 3c14229844: the three files pass, `language/global-code/unscopables-ignored.js` passes too, no file is lost.

A review with fresh context ran 131 programs against node. It found one kind of wrong answer, older than this issue for
ordinary names: `x += f()` in strict code recreated `x` where `f` deleted it. It throws a ReferenceError now. Four rows
of the tests of #8806 and #8754 that expected an abort compare with node now.

Tests: `tests/issue-9307-bare-write-of-a-built-in.test.ts`.
