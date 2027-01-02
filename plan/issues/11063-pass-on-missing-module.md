---
id: 11063
title: "A file that only passes on a missing module's exports does not stop the program"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: modules
goal: npm-library-support
sprint: Backlog
related: [7500, 11039]
---

# #11063 — A file that only passes on a missing module's exports does not stop the program

## Problem

```ts
// builtins.ts
import * as fs from "node:fs"; // the program has no file system
export { fs };
export const own = 1;
// main.ts
import { fs, own } from "./builtins.ts";
console.log(own);
export const read = (file: string) => fs.readFileSync(file);
```

With `--ir` js2 compiles a program that uses a missing module: an error is thrown where the code uses it. This program is
refused as a whole: `export fs has no local binding the Prepared path plans`. `export const g = fs` in place of the clause
compiles. Measured 2027-01-02: `@anthropic-ai/sdk` (#11039) has such a file, `internal/builtins/node.mjs`, and no program
that imports the SDK without a file system compiles.

## Implementation Plan

- `preparedSelectRefusal` (`src/ir/prepared-program/prepared-select-refusals.ts`) asks for a local target of each name in
  an `export { … }`. A name that an import binds is an indirect export, and belongs to another module. The code that
  imports it already has its own answer where that module is missing, so the clause needs none.
- So the check for missing modules goes, for every file. For the entry js2 already warns that it does not export the name.

### Acceptance criteria

- The code that uses such a name throws, with the message that a direct import gives. Everything else runs.
- The refusals of #7500 stay for names that nothing binds. No rule of its own for missing modules.

## Result

Test: `tests/issue-11063-pass-on-missing-module.test.ts`. Still refused, as before: a file
that reads the name from the namespace of a file that passes it on (`ns.fs`, `Object.keys(ns)`, `await import(…)`).

`tests/issue-7500-prepared-export-refusals.test.ts` had two rows that failed on main: `export { a }` of a name from a
pattern compiles since an earlier change. They are now among the rows that compile.
