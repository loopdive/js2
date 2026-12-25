---
id: 9275
title: "A program that prints objects and writes computed keys loses parseInt and parseFloat"
status: done
sprint: current
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: globals
goal: ir-full-coverage
related: [7172, 8213, 8373, 9038, 9206]
test: tests/issue-9275-library-calls-global-function.test.ts
---

# #9275 — parseInt read by a program whose console library calls it

## Problem

```js
function set(target, key, value) { target[key] = value }
set(table, "f", parseInt);
console.log({ a: 1 });
```

stops at `parseInt` (`unreachable`). The global object leaves out a function that
code calls directly while other code may replace the property (#8213), because the
direct call would keep the built-in. The console library (#7172) calls `parseInt`
and `parseFloat`, and `unseededGlobalFunctions` counted its calls as the
program's. Node's `os` module stops the same way (#9038).

## Implementation Plan

- `unseededGlobalFunctions` (`src/ir/realm/global-function-values.ts`) looks for
  direct calls in the program's own sources, as `mayWriteGlobalKey` beside it
  already does. A realm library's call means the built-in, whatever the program
  does to the global object (#8373).
- Acceptance: the program above prints; the library still formats `%i` where the
  program replaced `parseInt`; no new list and no new condition.

## Result

Both cases print what Node prints. A program without a realm library compiles to
the same bytes: its own sources are all its sources.
