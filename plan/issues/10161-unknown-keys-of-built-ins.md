---
id: 10161
title: "A key that the file does not spell gives what the built-in object has"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9067, 9999, 10051, 10154]
---

# #10161 — A key that the file does not spell gives what the built-in object has

## Problem

`f[name]`, where `f` can be a function of the language, gave the object flow an unknown value. All that such a value then
reaches counts as known to code outside the file. In Octane's EarleyBoyer one vector holds functions, pairs and numbers, and
the program reads it by index and by name.

## Implementation Plan

- `BuiltIns.anyProperty` (#9067) lists what the object at a path has, with one stand-in for all its functions, which does
  what any of them can do. Only the check of npm packages used it. Now the compiler does too (`#create`, `unspelled`).
  `Object.prototype` stays as it is: nearly every value has it, and #10051 decides what a key means there.
- A name that ends in a digit (#10154) finds only the properties whose names do, such as `Math.log2`.
- `caller` and `arguments` of a function are null in js2, so the compiler takes them for null or undefined. The check of
  npm packages is about other engines and still takes them for unknown.
- The stand-in is one of several objects (`isOneOfMany`). What code stores in it can be in each function of the language,
  and it can have what code stores in any: `Outside.changed` keeps both apart, and `Outside.alsoIn` says where they show.
  `onlyBuiltIn` must not take it for a function of its own.

## Result (2026-12-27, on the branch of #10154)

With #10133, #10134 and #10154, one reason is left why the pairs of EarleyBoyer get no layout, once its undeclared global
and its `eval` are taken out: code reads vectors that hold pairs by index.

Acceptance:

1. `tests/issue-10161-unknown-keys-of-built-ins.test.ts`: six programs whose objects keep their layouts and that answer as
   Node does, and 48 whose calls Node confirms.
2. The speed guard's programs keep their speed.

**Given up where it takes too many steps** (2026-12-27, found after merging main, by the tests of #9864 and #10215). In Lodash,
marked and every program that JavaScript code calls, whose value bridge reads keys of anything and calls what it finds, the calls
through all functions of the language had no end within 2,000,000 steps, where the analysis gives up. Now an analysis that follows
such a key has 100,000 steps left (`CallLimit`). When they run out, it starts again, and such a key gives an unknown value. The
same holds for `constructor` under a key of any object (#10051), which stopped Lodash. In addition, a call of all functions runs once per round:
EarleyBoyer takes 3,952 steps, with the same binary.

Steps in all, on main and with the whole stack: Lodash 267,067 and 399,329, marked 46,680 and 161,381, React 16,412 and 14,597.
The attempt that ends early is included.
