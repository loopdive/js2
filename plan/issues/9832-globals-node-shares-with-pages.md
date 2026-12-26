---
id: 9832
title: "A program made for Node has console, URL, setTimeout and the other globals Node shares with web pages"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: checker
goal: npm-library-support
sprint: current
related: [2528, 2736, 8467, 9816]
---

# #9832 — the globals of a program made for Node

## Problem

With `platform: "node"` or `"deno"` the type library leaves out all that `lib.dom.d.ts` declares. That is right for
`window`, but Node has `console`, `URL`, `setTimeout` and about sixty more of these globals. `console.log("a")` compiled
for Node threw when it was reached: "identifier "console" is not in scope" (measured 2026-12-26, main 1085356046).

## Implementation Plan

- `src/checker/node-library.ts` (new): of `lib.dom.d.ts`, the declarations of the globals that Node 24 and js2 have, and
  the types they name. A type whose value only a page has (`Window`, `Node`) stays out, so a program can declare its own.
- Those of Node that js2 lacks (`fetch`, `WebSocket`) are no error: packages name them behind `typeof` and in functions a
  program never calls. The checker's hint that names them stays.
- `src/checker/index.ts`: the library for Node and Deno has that part behind ECMAScript's.
- `src/checker/es-base-library.ts` (new): the list of ECMAScript's library files, moved out of the long `index.ts`.

Quality: two lists of names, no copy of any type.

Acceptance criteria: `tests/issue-9832-node-shared-globals.test.ts`; the tests that compile for Node keep their verdicts.

## Result

The 124 test files that name the platform have the same 23 failing tests as main. Reading the part out of the library takes
about 0.2 seconds, once per process, only for Node and Deno.
