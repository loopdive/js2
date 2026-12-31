---
id: 9703
title: "structuredClone without a host"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: stdlib
goal: npm-library-support
related: [9351, 9387, 9699]
---

# #9703: structuredClone without a host

## Problem

`structuredClone` is a global of every browser and of Node. js2 has none: a program that names it throws a ReferenceError
there. eslint clones the options of each rule with it, so its `Linter` could not check a file.

## Implementation Plan

- A part of the library of the web platform's classes (#9351), `src/stdlib/web/structured-clone.ts`, with the global
  `structuredClone`; it uses the part with `DOMException`. A program gets it only if it names the global.
- It clones primitives and their wrapper objects, plain objects, arrays, Map, Set, Date, RegExp, errors, DOMException,
  ArrayBuffer and its views, each object once. `transfer` detaches the caller's buffers after a successful clone.
  Functions, symbols, promises, weak collections and a SharedArrayBuffer (its clone would share the memory) are a `DataCloneError`.
- Acceptance: `tests/issue-9703.test.ts` compares 18 programs with Node.
- Code quality: no new mechanism; one file beside its siblings and one row in each table of the library.

## Result

All answers are Node's. Two differences are on purpose: `structuredClone.length` is 1, as Web IDL has it (Node: 2), and
the error for a missing argument has no Node code.

Not covered: `Blob` and `File`, which are cloned as plain objects, and a Proxy, which is cloned as the object it shows
itself as (Node refuses it).

The set-up code of the test262 runner (`scripts/test262-fyi-runtime.js`) detached a buffer with `structuredClone` where
that exists. With this part it always existed, so every test got the library, and 585 negative tests lost their verdict
in the merge queue. It now always uses the compiler's own entry; the lost tests that the queue repeated pass again.
