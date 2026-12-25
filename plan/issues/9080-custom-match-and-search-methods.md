---
id: 9080
title: "Prepared path: String.prototype.match and search ask the pattern's own Symbol.match and Symbol.search"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [7920, 8234, 8411]
---

# #9080 — `match` and `search` with a program's own method

## Problem

In a program that names `Symbol.match` or `Symbol.search`, every call of `String.prototype.match` or `search` ends the
program: "String.prototype.match in a program that may override Symbol.match". 22 open ES2015 test262 files do that (CI
run of `570228524`, 2026-12-24).

## Implementation Plan

`matchAll` already does both steps of §22.1.3.13-15: ask the pattern's method, else make a RegExp of the pattern and call
its method. A new module `src/ir/program/string-regexp-protocol.ts` holds them for the three methods; `regexpMatchOrSearch` and
`stringMatchAll` use it where the program may replace the method, and share how they make the RegExp.

Acceptance: answers equal node's; no test262 file is lost; the protocol is written once.

## Result

Of 248 test262 files of `match`, `matchAll`, `search` and their symbols, 17 more pass than in CI's run of `570228524`
and none is lost (IR path, 2026-12-24, this branch on main `9b63950ba`). Four of the open files are left: two need a second
realm, two an object that emulates `undefined`.

A primitive pattern is not asked for the method, as the current specification says; Node 22 still asks.

Still a run-time abort, as before: a pattern that is a proxy, and `search` after `delete RegExp.prototype[Symbol.search]`.
