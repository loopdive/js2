---
id: 10699
title: "The shipped lean `http` answers as fast as Node"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: stdlib
language_feature: node-builtins
goal: performance
parent: 9038
depends_on: [9510, 9648]
related: [9447, 9495, 10174]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #10699: The speed of the lean `http` as a program gets it

## Problem

The lean `http` (#9510) was faster than Node in a build made by hand, with a host in C that hands over texts. A program
gets it since #9648 with the sockets of WASI, and that form had not been measured. On main f1651b61cb
(2026-12-31, four cores in the cloud, one for the server, `GET /products`, 64 connections) it answers 23,800 requests a
second, Node 24.24 54,000.

## Implementation Plan

A profile with call stacks shows where the time goes, and the object flow (`js2 explain`, #8948) why code is general:

- **Bytes.** Each request went from the shared memory into a Uint8Array, from there into a text and back. The library of
  system calls gets `loadText` and `storeText` (`src/stdlib/system/memory.ts`), and `net/outside.js` takes the two
  functions that copy from whoever listens: Node's `net` keeps arrays, the lean `http` has texts.
- **`export default { … }`** hands the object of the module out, so that no request and no answer had fixed fields. The
  compiler follows a constant's name; `lean-http.ts` exports one.
- **`for (const { a } of list)`** switched off the fixed fields of the whole program, also where it stands in the
  program's own code: `takenApart` (`object-flow/pattern-parts.ts`) knew no value for it. It is what a turn of the loop
  gives; the lowering asks the same function already.
- **`Buffer.from` on js2's own `Buffer`** gives a value of which nothing is known, and a call on it let the flow assume that
  `String.prototype` may change (#10174): each `charCodeAt` of the program was looked up. `new Buffer(…)` is known.
- The calls of WASI go by their own names: a member of an object is any function to the compiler.

Quality: no second way for bytes and texts in `net/outside.js`, no new primitive in the compiler. `takenApart` stays the one
place that says what a pattern takes apart.

Acceptance: the program in `examples/http-server` without Node's `Buffer` answers as many requests as Node, with the same
answers; the claims of the analysis hold at run time (`tests/helpers/sealed-claims.ts` covers the new access).

## Result

RESULT

## Left open

- With Node's `Buffer` in the program the analysis gives up (32,598 values), and all of it stays general. A lean `Buffer`
  with the common functions would avoid Node's.
- A third of the time is the system's own for `read` and `write`, which Node pays as well.
- What a pattern in the head of a `for await` takes apart is still unknown.
