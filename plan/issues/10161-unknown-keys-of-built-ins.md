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

**Not in programs that JavaScript code calls** (2026-12-27, found after merging main, by the tests of #9864): the value bridge
reads keys of anything and calls what it finds. Followed through the stand-ins, a function of four lines took over 2,000,000 steps, where
the analysis gives up, instead of 2,545. There such a key still gives an unknown value (`BuiltIns.#isBridged`); 2,619 steps. Steps on main and
with the whole stack: Acorn 1,287,916 and 931,484, marked 320,665 and 263,540, `hono/utils/url` 31,393 and 21,605, React 16,412 and 14,595.
Without the bridge, marked takes 325,460 and 326,705.
