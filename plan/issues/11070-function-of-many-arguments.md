---
id: 11070
title: "Function as a value refuses more than three arguments"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
sprint: Backlog
related: [10218, 11039]
layer-budget-allow-built-ins:
  count: 7
  reason: "2027-01-02: the call that ended the program now makes the function; the error it replaces was one line, and the helpers for argument lists are reused."
---

# #11070 — `new F(...names, text)` with `F = Function`

## Problem

```js
const F = Function;
new F("a", "b", "c", "return a + b + c"); // Not supported by js2: %Function% of more arguments than its texts'
```

The built-in gives its texts to one function with three parameters, which holds for texts that the compiler knows. A text that only
run time knows has no such limit. zod writes its parsers this way: about 300 of the 820 tests of zod 4.6.7 that fail when
compiled by js2 (2027-01-02, `tests/dogfood/own-tests/run.mjs --package zod`) have this error.

## Implementation Plan

- `src/ir/program/dynamic-realm-code.ts`: a call with more arguments passes an Array of all as the first parameter, with the
  count. The Array is made by `argumentArray`, as for a rest parameter. A call whose few arguments are all known has no
  test for more.
- `src/stdlib/run-time-code/globals.ts`: the library takes the texts from that Array.

### Acceptance criteria

- Calls, `new`, `Reflect.construct`, `apply` and a class that extends `Function` answer as in Node for any number.
- `eval` still reads only its first argument, however many it gets.
- No new helper for argument lists.

## Result

Test: `tests/issue-11070-function-of-many-arguments.test.ts`.

Left: a program built with `--no-quickjs` still ends at such a call, as it does at any text that it does not know.
