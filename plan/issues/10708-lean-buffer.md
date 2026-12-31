---
id: 10708
title: "A server gets a lean `Buffer` with Node's API"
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
depends_on: [9510, 9648, 10699, 10715]
related: [9447, 9495, 10363]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #10708: A lean `Buffer`

## Problem

With #10699 the lean `http` answers about as fast as Node, but a program that names `Buffer`, as most servers do with
`Buffer.concat(chunks).toString()`, also gets Node's `buffer`. The object flow gives up on that code, so requests and
responses lose their fixed fields. Measured on 2026-12-31 on d8af2847e0 (`examples/node-http/server.cjs`, one core for
the server, 64 connections): 42,800 requests a second, and 50,300 for the same server without `Buffer`; Node 24.24
53,900.

## Implementation Plan

- **One set of encodings.** `scripts/node-lib/runtime/bindings/buffer.js`, the native part below Node's `buffer`, holds
  the encodings and the search as one file of 363 lines. They become `bindings/buffer/text.js` and
  `bindings/buffer/search.js`, which Node's `Buffer` and the lean one share.
- **The class.** `scripts/node-lib/runtime/lean/buffer.js`: `class Buffer extends Uint8Array` with the methods that work
  on bytes and texts. Not in it: `read…` and `write…` of numbers, `swap…`, the pool, the old `new Buffer()`.
- **The choice.** `src/node-library/lean-buffer.ts` reads the names of the program, as `lean-http.ts` does for `http`.
  Whatever it does not know (the class as a value, a name that the lean class lacks, `fs` that gives Node's buffers)
  brings Node's `Buffer`. The rule is on the safe side: a needless original costs speed, never an answer.
- **What goes away.** The two stand-ins of the lean `http` for `Buffer`, and the rules in `lean-http.ts` that decided
  when it could do without one.

### Acceptance criteria

- The lean class answers as Node's for each method and encoding, compared in thousands of calls.
- A program outside of the rule compiles to what it did before.
- One implementation of each encoding.
- The example server is faster warm and cold.

## Result
