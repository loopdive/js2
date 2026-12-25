---
id: 9353
title: "Prepared path: a program that sets its own globalThis.process reads it by its bare name"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8762, 9033, 9287]
---

# #9353 — A program that sets its own `globalThis.process`

## Problem

Bundlers put a polyfill of `process` in front of a program: `globalThis.process = { env: {}, … };`, and the code reads
`process.env.NODE_ENV`. The Prepared path refused the whole program:

```js
// node:buffer
globalThis.process = { env: { MODE: "test" } };
console.log(process.env.MODE); // identifier "process" is not in scope in <module-init>
```

The comment alone decides it. Where the text of a program names a Node module, the checker is given a declaration file
that declares `process`. TypeScript also counts the write of `globalThis.process` as a declaration, so the name has two:
one of the lib and one that is a property write. `builtinGlobalFacts` accepted a name that only the lib declares, or only
property writes, and took the mixture for a binding of the program.

## Implementation Plan

- `src/ir/realm/builtin-global-binding.ts`, `hasBinding`: a declaration of a declaration file binds nothing in the
  program, like the property write beside it. The read then asks the global object, as without the declaration file.
- No new helper: the predicate gets one more case beside its siblings.

Acceptance criteria: the two failing rows of the test pass and print what Node prints; the proving programs keep their
bytes.

## Result

A program with such a polyfill compiles and prints what Node prints. Two of the three rows of
`tests/issue-9353-own-process-global.test.ts` fail without the change, the third is the case that already worked.

Open: an assignment to the bare name after that (`process = other;`) is still refused ("assignment to undeclared
identifier"), with a message that names it.
