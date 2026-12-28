---
id: 10252
title: "Functions of the page have the text of a built-in"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8853, 10220]
---

# #10252 — Functions of the page have the text of a built-in

## Problem

`String(document.createElement("div").appendChild)` answers a line of the compiler's own code for pages
(`appendChild(...args) { return run(3, …`), where a browser answers the text of a built-in. A program that may convert a
function to a string also holds the texts of all these functions.

## Implementation Plan

- `functionSourceTextOf` already gives a library's functions the text of a built-in, by `holdsBuiltins`
  (`program-parts.ts`). The files of the value bridge belong to that question: their functions stand for the page and the
  host. A program cannot have a file of such a name (`ir-option/compile.ts` refuses it;
  a review found that a path with backslashes got through, which `isValueBridgeFile` now splits, too).
- The other user of the question, `isCompilerSource` (`compiler-calls.ts`), had the bridge as a case of its own, which goes.
- Correctness: `tests/issue-10252-texts-of-page-functions.test.ts` and the tests of pages and function texts.
- Code quality: no new predicate, one case fewer.

## Result

The calendar of the playground with `-O3`, main 5caf1880b, 2026-12-28: 253,315 to 248,793 bytes on WasmGC, 352,162 to
343,052 on linear memory.

With `node:util` in the program, `util.inspect(element.constructor)` answers `[Function: PageObject]` in place of
`[class PageObject]`.

## Left open

The files of Node's library keep their texts: its code looks at them to tell classes from functions.
