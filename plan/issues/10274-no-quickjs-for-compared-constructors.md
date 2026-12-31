---
id: 10274
title: "No QuickJS where a program only compares values with a constructor of functions"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [10218, 10208, 10212]
assignee: "ttraenkler/bundle-lane"
---

# #10274 — No QuickJS where a program only compares values with a constructor of functions

## Problem

`readable-stream`, which bundlers put in for `node:stream`, has

```js
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
isAsyncFunction: (value) => value instanceof AsyncFunction
```

Since #10218 the variable alone brings QuickJS (0.5 MB, and as much of js2's runtime), although no text can reach it, and
`--package-link static` compiles such a program whole.

## Implementation Plan

- `src/ir/eval/run-time-text.ts`: the places where a program only asks what a value is (`typeof`, a comparison, `instanceof`, a
  statement) become one predicate, `isOnlyAsked`, for the constructor itself and for the variable that has it. The variable counts
  only if one of its uses goes on. Uses are found with `referencesTo`; a namesake
  counts too unless a scope certainly binds it (`resolvesBelow`).
- `src/compiler/run-time-code-library.ts`: only the program's own files are asked (`filesOfProgram`, which replaces two equal filters). `primordials.Function = Function` in Node's library brought
  QuickJS into every program that has `util.inspect`, such as one with `node:stream`.
- A variable that others can see counts as before: an exported one, one of a script, and any in a file with a direct `eval` or
  `with`.

Code quality: no second list of harmless places, no walk of its own.

Acceptance: such a program has the bytes of one that may run no texts, and every other use still brings the engine.

## Result

A bundle of 1 MB with `readable-stream` contains no QuickJS any more, and `--package-link static` links it. On 4 processors with
`-O0`, one run each, with #10208 and #10212: 331 s in parts, 584 s whole (2026-12-28, main 54cb14dc71). A program that
imports `node:stream` had the engine because of Node's own `primordials`, which hold every constructor.

Tests: `tests/issue-10274-compared-function-constructors.test.ts`; `tests/issue-10218-run-time-texts.test.ts` still answers as Node.

Limit: `value.constructor === AsyncFunction ? value.constructor(text) : …` brought the engine by the variable alone. It throws now,
as `value.constructor(text)` without a variable always did (`docs/run-time-code.md`).
