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
---

# #9910 — Exports of TypeScript files by js2's own flow

## Problem

A written result decided how JavaScript calls an exported function: `function f(): number { return "abc" as any }` gave NaN.
#9870 made type errors optional and sent all exports of a program with a wrong type over the value bridge. For that,
TypeScript's type check still ran in every compile, and it says nothing about a cast, `JSON.parse` or `@ts-ignore`.

## Implementation Plan

- `ir-option/export-types.ts` (#9876) answers for TypeScript files too. The flow is asked where all parameters are scalars.
  Where it proves the result, that is the type; anywhere else the written type is a guess, and the bridge finds out.
- What a parameter is written as holds for the calls from JavaScript, and only for exported functions: the flow follows what
  the program itself passes (`Definitions.#fromOutside`).
- The function counts, not the type of the variable that holds it: `export const f: number = () => 5` is a function.
- A member of an `enum` has the type of the value that the source tells (`typescript-text/enum-values.ts`).
- Removed: `result-types.ts` and `member-sites.ts` (#9156), which looked for stores of another type, and `wrongTypes` (#9870).
- The type check only runs with `checkTypes`.
- Acceptance: right answers for all wrong declarations of #9870 and those above; functions of numbers keep their size.

## Result

- 33 kinds of exports, with and without the bridge, compared with Node and with the code before: 11 wrong or missing answers
  are right now, none got worse.
- A function that returns what a `Map` holds now needs the bridge: only the written type says that it is a number.
- Left for later: the checker still says what a written type means; #9896 has a reader for that.
