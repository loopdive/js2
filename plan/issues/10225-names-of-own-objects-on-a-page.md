---
id: 10225
title: "A page program that looks up names in its own objects doesn't hold the names of all page members"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9553, 10033, 10220]
---

# #10225 — Names looked up in the program's own objects

## Problem

`table[key]` on a page, with `const table = { a: "x" }`, brought in the names of all members that objects of the page
have. A bisection found PR 9958 (#10033, js2's own checker instead of TypeScript's): with it the module without `-O`
grew from 321,872 to 531,393 bytes. js2's checker calls an object that the program makes `object` (`NonPrimitive`), and
`runTimeNames` took that for an object that may be the page's.

## Implementation Plan

- `src/ir-option/page-names.ts`: `object` stands for an object of the program or of a built-in, since the flow leaves
  everything that comes from the page open. It counts as the page's only where the program may give an object a
  prototype (`Object.create(x)`, `setPrototypeOf`, `__proto__`, a store into `prototype`).
- Tests: `tests/issue-10225-names-of-own-objects.test.ts`, both directions.
- Code quality: no new pass over types; the question stays in `runTimeNames`.

## Left open

A parameter of an exported function (`table: Record<string, string>`) and the answer of `JSON.parse` are still taken for
an object that may be the page's: the written type isn't there any more when this is asked. TypeScript's checker told
them apart (349,784 bytes against 584,134 for the parameter, without `-O`).

## Result

Bytes with `-O3`, 2026-12-27, main f09f71ab4 and after, for a page program that looks up one name in its own table:
WasmGC 429,984 to 235,445, linear memory 588,126 to 333,832. The playground's calendar keeps its size (338,418 and
432,488).

An object that inherits from an element now finds the element's members also where the names are built at run time
(`{ __proto__: element }` did not before PR 9958).
