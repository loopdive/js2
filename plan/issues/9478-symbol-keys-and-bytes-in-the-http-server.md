---
id: 9478
title: "The compiled HTTP server spends a sixth of a request on symbol keys and on bytes as text"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: symbols
goal: performance
related: [9452, 9463, 7934, 8541, 7839]
origin: "Project lead, 2026-12-25: why does the HTTP server take 0.96 ms for a request where Node takes 0.06 ms?"
---

# #9478 — Symbol keys and bytes as text in the HTTP server

## Problem

One warm `GET /products` of `examples/http-server`, called in the process without
a network, 2026-12-25, main 787afbb14b:

| The same program | ms for each request |
| --- | --- |
| js2, WasmGC | 0.75 |
| V8 | 0.035 |
| V8 without its compilers (`--jitless`) | 0.20 |

The boundary takes at most 0.13 ms of it and the garbage collector about 1 %. The
rest is Node's library and our bindings, spread over many functions. Two places
stand out in the profile:

- **`js.object.key-path-unresolved`, 9 %.** An access by a Symbol known only at run
  time (`this[kNeedDrain] = false`) must not miss a well-known symbol that a
  built-in object leaves out. It walked the prototype chain once for each such
  object, five times here, and only then asked whether the key is such a symbol.
- **`charactersOf` of the buffer binding, 7 %.** It called `String.fromCharCode` and
  read `length` for each byte.

## Implementation Plan

1. `dynamic-member-access.ts`, `unheldOwnersGuard`: compare the key first, walk only
   for a symbol that the object leaves out. `keyPathReaches` writes its answer
   where the caller wants it, as the other tests do.
2. `source-object-bodies.ts`, `buildSourceKeyPathUnresolved`: the walk that remains
   asks for objects with unknown keys. Where the chain has none, the key does not
   matter, so it is not looked up (`answerForOrdinaryPath`).
3. `scripts/node-lib/runtime/bindings/buffer.js`: a table of the 256 characters, and
   `set` instead of a loop that copies bytes.

Code quality: no second mechanism, both arms of the guard take one path.
Correctness: `tests/issue-9478-symbol-keys.test.ts` compares accesses by symbols
with Node on both backends; the existing tests of #7934, #7839 and #8083 cover
the symbols that built-in objects leave out.

## Result

2026-12-25, both columns from main 20aa2758eb, without and with this change:

| | Before | After |
| --- | --- | --- |
| Warm: one request in the process, ms, best of five in turns | 0.764 | 0.628 |
| of it: reading the answer, ms | 0.108 | 0.062 |
| Warm: one request over the network, ms, median, two runs | 1.17, 1.14 | 1.02, 1.01 |
| Cold: first answer, ms, two runs | 713, 705 | 294, 278 |
| Memory, MB | 450 | 310 |
| Module, MB | 29.7 | 21.2 |
| An object with four symbols as keys, WasmGC, µs | 1.11 | 0.31 |
| The same, linear memory, µs | 1.07 | 0.56 |

The cold gain, the memory and the size have one cause: the compiler runs the
server's top-level code itself where that takes at most 400 million steps
(#9059). It took 433 million and now takes 372 million. The server stays below the
limit by 7 %, so a change that makes its start costlier can lose this again.

An independent review compared more than 100 programs and 2,000,000 calls of the
buffer binding with the state before and with Node, and found no difference. Two
costs it measured: the walk no longer stops at an own key, so on linear memory a
read behind a prototype chain of 30 objects takes as long as before; and
`set` of 3 bytes takes 87 instead of 46 ns, where 1,000 bytes take 7 instead of
16 ns each.

The gateway of the example then gave the server its connections as streams
(`server.emit("connection", stream)`, which Node documents) instead of a second
connection of the program to itself. Measured the same day over the network:
0.68 ms for a request, 263 ms for the first answer, 301 MB.

## Left open

- What the start of the server does with 372 million steps.

The rest of the request is spread thin: about 30 % is the program's own code, 25 %
looks up properties and 10 % are calls of functions known only at run time.
`length` of a TypedArray known only at run time costs about 60 ns, because it is
a getter two prototypes up.
