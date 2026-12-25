---
id: 9217
title: "Prepared path: a sloppy function's own `caller` is `undefined`, not `null`"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 7489]
---

# #9217 — `caller` where callers are not supported

## Problem

On the IR path a sloppy function has an own `caller` that is always `null` (#7489): js2 does not track who called a
function. The property is an extension the specification allows and does not define. Code that asks for support compares
with `undefined`, as two ES5 files of test262 do (`10.6-13-a-2`, `10.6-13-a-3` in `language/arguments-object`): they
take `null` for a caller and call it, which throws a TypeError.

V8 answers the calling function while the function runs and `null` else. `null` always was right only for the second.

## Implementation Plan

- `source-function-object-bodies.ts`: the value the property gets is `undefined` (`builtinUndefined`), still read only.
- Tracking callers is no option: every call would pay for it.

`tests/issue-7489-function-caller.test.ts` holds the tests.

Acceptance: both files pass; the files of test262 that name `caller` (about 100) keep their verdicts, since a strict
function is still never the answer. Code quality: one value changes, no new branch.

## Result

Measured 2026-12-25 on the IR path, standalone, on main 7f910289b: 254 files that name `.caller`. 247 pass, among them both
files of this issue. The other 7 (`eval` or `Function` texts, a generator's restricted properties) fail the same without
the change. One test of #7489 failed on main already (its fake builder kept the last call, and an async function makes
two); it is fixed here.
