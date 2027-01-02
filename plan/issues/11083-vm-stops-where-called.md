---
id: 11083
title: "One vm script that js2 cannot run stops the whole program, with --ir too"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
goal: npm-library-support
sprint: Backlog
related: [10064, 10180, 10762, 11039]
---

# #11083 — an unknown `vm` script stops its call, not the program

This replaces the rule of #10064 that such a program is refused also with `ir: true`, so that no one can catch a missing
binding. Since #10762 there is no missing binding: the call throws an error that names js2.

## Problem

```js
import vm from "node:vm";
const gc = vm.runInNewContext("gc"); // in one test of zod
```

With `ir: true` all that js2 lacks throws where it is reached (#9021). Only `vm` in an ES module did not: the program was
refused, and the message said "Use 'ir: true'", which it had. Two test files of zod 4.6.7 have one such line each, and all
their 91 tests were lost (2027-01-02, `tests/dogfood/own-tests/run.mjs --package zod`). CommonJS files have Node's own `vm`
for this since #10762.

A second fault: beside a file with Node's own `vm`, a known script without `createContext` failed with "called value is not a
function". Node's library was cut to what the program names, and js2's `vm` for known scripts calls more.

## Implementation Plan

- `src/node-library/vm-module.ts`: every file with an unknown script gets Node's own `vm`. `withScriptsVm` always answers the
  imports, with a list `lacks` for the files that are ES modules.
- `src/ir-option/compile.ts`: these join the other lacks of the program, so they are an error without `ir`, a warning in a
  package (#10180), and nothing with `ir`. The special exit for them goes.
- `src/node-library/module-files.ts`: names what js2's `vm` takes of Node's.

### Acceptance criteria

- With `ir`, a program runs up to such a call, and the call throws an error that names it.
- Without `ir` the message is the same as before.
- No second list or special exit for lacks of Node's modules.

## Result

Test: `tests/issue-11083-vm-stops-where-called.test.ts`.
