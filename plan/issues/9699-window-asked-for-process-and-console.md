---
id: 9699
title: "A program that asks its window for process or console stops at start"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir-option
goal: npm-library-support
related: [9168, 9298, 9692]
---

# #9699: A program that asks its window for process or console stops at start

## Problem

`typeof window !== "undefined" && window.process` beside a use of `localStorage` throws when the program starts (main
f626c0e4bc), before any of its own code runs, so no `try` catches it. This is the browser part of the package `debug`,
which its `index.js` requires beside the part for Node. So every program with `debug` stopped, eslint among them.

The page library puts the realm's globals that a program reads as members of its window (`window.Math`) on the window at
start: `Object.assign(window, { Math, process, console })`. A read of a global that the program does not hold is a throw:

- `process` is Node's. The library file has none, and no browser's window has one either.
- `console` is held only where the source names one of the methods that the realm models, not for `window.console.firebug`.

The same file reads `localStorage` as `try { return localStorage; } catch …`. That made every program with `debug` one for
a web page: 5.5 MB instead of 1.3 MB, and `URL` the page's, which is `undefined` where there is no page.

## Implementation Plan

- `src/ir-option/name-reads.ts` (`isGuarded`): a `return` of the global itself from a `try` with a `catch` asks for it, as
  `typeof` does. A `try` around a use (`try { await fetch(…) }`) does not: such a program needs its page.

- `src/ir-option/page-program.ts`: a name of `HOST_ONLY_GLOBAL_NAMES` is no realm global of the window, so
  `window.process` is `undefined`, as in a browser.
- `src/ir-option/page-library.ts`: the window's other globals are getters, so one that the program lacks throws where it is
  asked for, and not at start.
- Acceptance: `tests/issue-9699.test.ts` on both backends; the tests of #9168 and #9298 stay green.
- Code quality: one predicate and one helper of the library's text; both use tables that exist.

## Result

`require("debug")` starts, and runs without a page. `window.console` in a program that names no method of `console` still throws where it is read.
