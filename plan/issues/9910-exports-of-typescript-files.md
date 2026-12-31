---
id: 9910
title: "What a TypeScript file exports is found by js2's own flow, and TypeScript's type check no longer runs by default"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir, frontend
goal: ir-full-coverage
sprint: current
related: [9156, 9554, 9870, 9876]
# 2026-12-27: takes the place of the questions in ir-option/result-types.ts, which this deletes; #10009 answers it itself.
oracle-ratchet-allow:
  - src/ir-option/export-types.ts
---

# #9910 — Exports of TypeScript files by js2's own flow

## Problem

A written result decided how JavaScript calls an exported function: `function f(): number { return "abc" as any }` gave NaN.
#9870 made type errors optional and sent all exports of a program with a wrong type over the value bridge. For that,
TypeScript's type check still ran in every compile, and it says nothing about a cast, `JSON.parse` or `@ts-ignore`.

## Implementation Plan

- `ir-option/export-types.ts` (#9876) answers for TypeScript files too. The flow is asked where all parameters are scalars.
  Where it proves the result, that is the type; elsewhere the bridge finds out from the value.
- The answer belongs to the export, not to the function that TypeScript names for it: `cond ? a : b`, `[a, b][1]` or a
  variable with a second function gets the results of all functions that the flow finds there (`functionsHeld`).
- What a parameter is written as holds for the calls from JavaScript, and only for exported functions: the flow follows what
  the program itself passes (`Outside.#argumentsFor`), and a missing argument there is `undefined`.
- The function counts, not the type of the variable that holds it: `export const f: number = () => 5` is a function.
- A member of an `enum` has the type of the value that the source tells (`typescript-text/enum-values.ts`),
  unless the program does more with the object than read members (`typescript-text/changed-enums.ts`).
- What a namespace adds to a class or function of its name is unknown to the flow (`Statements`).
- Removed: `result-types.ts` and `member-sites.ts` (#9156), which looked for stores of another type, and `wrongTypes` (#9870).
- The type check only runs with `checkTypes`.
- Acceptance: right answers for all wrong declarations of #9870 and those above; functions of numbers keep their size.

## Result

- About 110 kinds of exports, with and without the bridge, compared with Node and with the code before: 20 wrong or
  missing answers are right now. 805 programs compile to the same bytes.
- A program with an `enum` of another module is analysed as a whole now (`program-modules.ts`).
- Programs that need the bridge now (about 100 KB in a development build), with the same answers: a function that returns
  what a `Map` holds or what a `namespace` function gives, and any export of a program whose modules cannot be analysed
  together (`import()`, import cycles through a value that is not known).
- Without the bridge (`hostBridge: "off"`), an export whose result is a string is left out instead of giving NaN.
- Still wrong, as before: a function exported under two written types, or given to a value from outside
  (`o.items.forEach(f)`), counts as called with the type it is written with; `var f` declared twice.
- Not changed: without the bridge a Boolean result arrives as 1 or 0.
- Left for later: the checker still says what a written type means; #9896 has a reader for that.
