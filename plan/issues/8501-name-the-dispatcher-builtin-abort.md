---
id: 8501
title: "The call dispatcher's abort for a built-in it cannot run has no name (Prepared)"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7354, 7557, 8500]
---

# #8501 -- The call dispatcher's abort for a built-in it cannot run has no name (Prepared)

## Problem

A program that calls a built-in the realm does not run ends in a trap without a reason (main b8631823f1):

```js
Object.entries({ a: 1 }).map(function (e) { return e[0]; }).join("-"); // unreachable in __call_fn_method_1
```

Without a function in the program the same call aborts by name ("call of a different builtin through a method value").
The bare trap is `buildClosureInvocationFailure` (`src/runtime/wasmgc/values/closure-method-body.ts`): a callee that is a
built-in, in a program without the realm's built-in caller.

## Direction

The named sites (`js.value.unsupported_at`) belong to the IR and number the program's call sites. The realm's own aborts
are named by the function they trap in (`...:builtins:unmodelled:<id>`, `native-builtin-functions.ts`), which the
census and the test262 runner print. The dispatcher can do the same: one reserved function whose name says "call of a
built-in", called before the `unreachable`. Every program with that arm grows by one small function.

Separately: `Object.entries` as a call is not run at all in these programs; `Object.keys` is.

## Result

Done with #8511 (PR 8525, `tests/issue-8511-ir-builtin-calls-beside-computed-read.test.ts`): the arm ends in `__call_of_a_builtin_this_program_cannot_call_through_a_value`. Measurements
and limits are in issue 8511.
