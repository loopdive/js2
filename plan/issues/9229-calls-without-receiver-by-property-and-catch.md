---
id: 9229
title: "Prepared path: a global made by a computed write is called by name, and a thrown function through its catch parameter"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: bug
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8813, 9196]
---

# #9229 — two calls that pass no receiver

## Problem

Two ES5 files of test262 fail on the IR path (measured 2026-12-25), each only together with the test harness:

- `built-ins/Object/S8.6.2_A5_T4.js`: `this["beep"] = function () { … }; beep();` does not compile. The planner kept the
  key off the records as soon as the program names `eval` anywhere, and the harness names it.
- `language/statements/try/12.14-13.js`: `function foo() { this.x = 1; } try { throw foo; } catch (e) { e(); }` stops with
  `native-realm:builtins:unmodelled:%GlobalObject%`. #8813 passes the global object to functions some call names; here
  the call names the catch parameter.

## Implementation Plan

- `script-var-properties.ts`: only a direct eval in the Script's own code can declare such a name, and `scriptEval`
  already answers that for the `with` case (#8135). Ask it in both places and drop the coarser `dynamicCode` flag.
- `receiverless-calls.ts`: where a call names a catch parameter, `declarationsCalledByName` also takes what the `throw`
  statements throw: the declarations of a thrown name, or a thrown function expression.

Acceptance: both files pass, no file is lost among those with `with`, `this` writes beside `eval`, or a call of a catch
parameter. Code quality: no new flag and no second walk; `script-var-properties.ts` gets shorter.

## Limits

- A function thrown any other way than by its name or as itself (`throw o.f`, `throw (1, f)`) keeps the limit of #8813.
- A direct eval in a function that names such a global (`function g(s) { return eval(s); } g("beep()")`) still aborts, as
  evals of texts known only at run time do.

## Result

Measured 2026-12-25 on the IR path, standalone, on top of #9196 (PR 9080): both files pass. Of 535 files with `with`, a
write through `this` beside `eval`, or a call of a catch parameter, 490 pass; the 45 others fail on main 28c6ba0ef too.

The review found that a call of a namespace import crashed the compiler; fixed, with a test.

Tests: `tests/issue-9229-receiverless-calls.test.ts`.
