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
responses lose their fixed fields. Measured on 2026-12-31 on d8af2847e0 (`examples/http-server/server.cjs`, one core for
the server, 64 connections): 42,800 requests a second, and 50,300 for the same server without `Buffer`; Node 24.24
53,900.

## Implementation Plan

- **One set of encodings.** `scripts/node-lib/runtime/bindings/buffer.js`, the native part below Node's `buffer`, holds
  the encodings and the search as one file of 363 lines. They become `bindings/buffer/text.js` and
  `bindings/buffer/search.js`, which Node's `Buffer` and the lean one share.
- **The class.** `scripts/node-lib/runtime/lean/buffer.js`: `class Buffer extends Uint8Array` with the methods that work
  on bytes and texts. Not in it: `read…` and `write…` of numbers, `swap…`, the pool, the old `new Buffer()`.
- **The choice.** `src/node-library/lean-buffer.ts` reads the names of the program, as `lean-http.ts` does for `http`,
  and only a server on the lean `http` gets the class. The class as a value, a name that the lean class lacks, also in
  pieces as in `bytes["read" + type]()`, and modules that give out Node's buffers bring Node's `Buffer`.
- **What goes away.** The two stand-ins of the lean `http` for `Buffer`, and the rules in `lean-http.ts` that decided
  when it could do without one. The module texts for `http` and `buffer` come from one function (`lean-module.ts`).

### Acceptance criteria

- The lean class answers as Node's for each method and encoding, compared in thousands of calls.
- A program outside of the rule gets the same files of Node as before.
- One implementation of each encoding.
- The example server is faster warm and cold.

## Result

`examples/http-server/server.cjs` without a change, `GET /products`, one core for the server, median of 6 rounds
(2026-12-31, cloud box with four cores, Node 24.24; "before" is a build of d8af2847e0):

| | before | with the lean `Buffer` | Node |
|---|---|---|---|
| 64 connections, requests a second | 39,600 | 52,600 | 61,400 |
| of the core, per request | 25.1 µs | 19.0 µs | 16.2 µs |
| one connection, per request | 38.4 µs | 41.6 µs | 39.5 µs |
| first answer after the start | 11.0 ms | 8.5 ms | 37.8 ms |
| memory | 22 MB | 13 MB | 72 MB |
| the program | 8.5 MB | 3.5 MB | |

The box was noisy: single rounds of one build differ by up to a third. A first run of 4 rounds gave 40,700, 50,000 and
61,900. With 64 connections the server is a third faster than before and still about 15 % behind Node.

`tests/issue-10708-lean-buffer.test.ts` compares the class with Node's in thousands of calls. The review compared 0.9
million random calls of it, and 1.2 million of the shared encodings with the version before, which gave no difference.

### Known differences

- A method whose whole name comes from outside the program (`bytes[request.url]()`) is not seen by the rule.
- `for (const key in buffer)` does not visit the methods, and `console.log` does not show properties that the program
  adds to a buffer.
- `buffer.compare` with an array whose memory was handed over throws; Node counts it as empty.
- Errors: Node writes `9_007_199_254_740_992` for large numbers, and gives `ERR_MEMORY_ALLOCATION_FAILED` for a buffer
  that is too large.
