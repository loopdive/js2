---
id: 9776
title: "Prepared path: a program that sets its own performance or timers may use the web platform's classes"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
sprint: current
related: [8373, 9033, 9351, 9353]
---

# #9776 — `globalThis.performance = …` beside `AbortController`

## Problem

Test setups and bundles put their own clock or timers on the global object. Beside a class of the web library this was
refused: "the program declares performance, a global a realm library reads".

```js
globalThis.performance = { now: () => 5 };
new AbortController();
```

The refusal hid a wrong answer. The library looked `performance`, `setTimeout` and `queueMicrotask` up on each use, so
where nothing refused the store (a computed key `globalThis[key] = …`, a store inside a function), `timeStamp` was 5
instead of the time and `AbortSignal.timeout` used the program's timer. Node's classes keep their own clock.

## Implementation Plan

- `src/stdlib/web/events.ts` and `abort.ts` take the three functions while the library starts, before any code of the
  program.
- `libraryConflict` (`src/ir/realm-library/demand.ts`) allows a name that only property
  stores of the program declare (`isExpandoSymbol`), that a library defines, and that is read where a module starts
  (`runsAtStart`). A `var` or a function of the
  name, a read inside a function and a replaced built-in (`globalThis.Math = …`) are refused as before.

Acceptance criteria: the rows of `tests/issue-9776-own-library-globals.test.ts` answer as Node; the 805
programs of `scripts/prepared-byte-identity.mts` keep their bytes (programs with `Event` change); no new list of names.

## Result

All rows answer as Node; 805 of 805 programs are byte-identical (2026-12-26, against main 0233303a0). Not covered: a program that replaces a built-in by a computed key (`globalThis["Ar" + "ray"] = …`)
still changes what the libraries read, as before. Programs
with Node's own library modules (`node:timers`) beside such a store were not tried.
