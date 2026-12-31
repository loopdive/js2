---
id: 9899
title: "A program made for Node finds process and Buffer on globalThis"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: medium
feasibility: easy
reasoning_effort: low
task_type: feature
area: ir
goal: npm-library-support
sprint: current
related: [9816, 9832]
---

# #9899 — `globalThis.process` and `globalThis.Buffer` of a program made for Node

## Problem

Since #9816 a program compiled with `platform: "node"` has Node's `process` and `Buffer`, but as names only.
`globalThis.process` was `undefined` in a project, and an error in a single text ("The IR path does not support 'process'
yet"). hono reads its environment that way (`const { process, Deno } = globalThis`), so one of its own tests failed.

All of `process` is large (3.6 MB in the program below), so what a program takes of it has to be followed here too.

## Implementation Plan

- `src/node-library/global-object.ts` (new, pure syntax): the names a file has for the global object (`globalThis`, `global`,
  `const root = globalThis`) and the members it reads of one, by `.name`, `["name"]` or a pattern.
- `src/node-library/module-names.ts`: `globalThis.process` is the module `process`, so that the existing tracing of members
  cuts it. The name in `{ process }` is no use of the module by itself.
- `src/node-library/module-files.ts`: the file that stands for the module defines the property, not enumerable as in Node.
  It is imported by each file that reads it and so runs before.
- `src/ir-option/compile.ts`: such a global is no lack of the program.

Quality: no second tracing of members beside the one of `module-names.ts`; `Buffer` and `process` stay rows of one table.

Acceptance criteria: `tests/issue-9899-process-of-global-object.test.ts`, hono's test of its dev helper, and no other bytes
for a program that does not read one of the two of the global object.

## Result

Measured 2026-12-27 on main 1bcc9532c4 plus this change (programs that read neither off the global object: same bytes as main d07391e1f2):

- hono's `src/helper/dev/index.test.ts` compiled for Node: 8 of 8. For the web, where no `process` exists, it stays at 7 of
  8, so the suite now compiles this file for Node, as it does those of `utils/buffer` and `utils/crypto`.
- hono's color helper: 491 KB. The same function over the name `process`: 483 KB. With all of `process`: 3.6 MB.

## Left open

A global object that comes from an expression (`typeof global === "object" && global`) is not followed: its `process` stays
`undefined`.
