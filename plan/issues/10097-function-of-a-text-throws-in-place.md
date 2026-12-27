---
id: 10097
title: "IR path: Function(…) of a text made at run time throws where it runs, not in place of the function around it"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: function-constructor
goal: npm-library-support
related: [7557, 9021, 9218]
---

# #10097 — a library's test for `Function` ends the program

## Problem

```js
try { const F = Function; new F(""); return true; } catch (_) { return false; }
```

`zod` 4 asks this way whether the host lets it make code, and validates without generated code where it does not.
js2 cannot compile a text that the program makes at run time. It refused the call while legalizing the function, so with
`unsupportedCode: "throw"` (#9021) the whole function was replaced by a throw, its own `catch` included, and the program
ended (main 8fb0c814c, 2026-12-27).

## Implementation Plan

- `src/ir/program/dynamic-realm-construction.ts`: the family `function` answers the run-time abort (`b.abort`), as
  `eval` through a value does in `dynamic-realm-code.ts`, instead of the refusal at compile time. With `"throw"` that is
  an ordinary Error where the call runs; otherwise the program ends there with the reason of the site.
- §19.2.1.2 HostEnsureCanCompileStrings lets a host refuse with an exception, so programs are written for it.
- A text that the compiler knows is compiled as before. One that it knows but cannot lower ends at the call too, where
  the program was refused before.
- The compile lists the call as an operation that may throw, no longer as refused code, so the command line prints no
  warning for it. The message names the function around the call.

### Acceptance

1. `zod`'s sample program answers as Node does.
2. `catch` and `finally` around such a call run, for `new` and for a call, through a name and directly.
3. Quality: one existing mechanism, no new one.

## Left out

- Compiling texts at run time. `ajv` needs it: it validates only with code it has written.
- `Function.call(…)`, `Reflect.construct(Function, …)` and `f.constructor(text)` still end the program.

## Result

`tests/issue-10097-function-of-a-text.test.ts` holds the case of `zod`. In `tests/issue-7487-prepared-literal-function.test.ts`
four programs that were refused now compile and end at the call.
