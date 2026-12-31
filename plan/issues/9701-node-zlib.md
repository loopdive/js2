---
id: 9701
title: "Node's own `zlib` in WASI commands: gzip and deflate on js2's own code"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9689]
related: [9696]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9701: Node's own `zlib`

## Problem

js2 shipped no `zlib`, so a program that packs or reads gzip or deflate, or loads a package that may do so, stopped at
the import. Node's part of it is C++ over the C library zlib, which a WASI host does not have.

## Implementation Plan

- `src/stdlib/compression/`: deflate (RFC 1951) in both directions, the containers of zlib (RFC 1950) and gzip
  (RFC 1952), and their checks, in plain TypeScript without anything of Node. The levels, strategies, hash and block
  sizes are those of the original zlib, so that it makes the same bytes.
- `scripts/node-lib/runtime/bindings/zlib.js` is Node's `ZlibStream` on top: modes, dictionaries, several messages in a
  gzip file, the errors with zlib's texts and numbers. `zlib/constants.js` has the names that Node hands out.
- `scripts/node-lib/stdlib-bindings.mts` took one folder of js2's library to the bindings; now it takes a list of them.
- `zlib` joins `SHIPPED_MODULES`: Node's `lib/zlib.js`, cut to what a program takes.

## Acceptance criteria

- For levels 1 to 9, all strategies and several window sizes the bytes are those of the original zlib.
- Node reads what js2 packs, and js2 what Node packs, in parts of any size.
- A WASI program over `node:zlib` prints what it prints in Node.
- Code quality: one concern per file, no part of the format written down twice.

## Result

- Node's own tests, with its cut library run in Node: of 67 that Node passes there, 34 pass. 28 ask for Brotli or
  Zstandard; the others compare a `Buffer` of the test with one of the library, which only happens in that setup.
- In Node, packing takes 2.7 times and reading 4 to 5 times as long as the C library.

- A review with fresh context compared about 400,000 random cases with Node's own binding and zlib 1.3. Fixed after it:
  data that reaches back farther than its window, writing behind a finish, `reset` after `params`, mixed messages in
  `unzip`, invalid codes at the end of the data, and one write that packed far more than its output has room for. The
  same comparison afterwards finds no other data and no other error.

## Left open

- Brotli and Zstandard. `zlib.brotliCompress` and its like throw that js2 lacks them.
- `process.versions.zlib` is still a value js2 lacks.
- Level 0 makes the blocks as large as it can; zlib goes by the room of its caller, so the bytes may differ.
- Raw data that ends exactly where the output is full: the count of input left over can be one byte too low.
- Each message of a gzip file gets a window of its own, so a file of very many tiny ones takes longer than in Node.
- js2's globals `CompressionStream` and `DecompressionStream` could stand on the same files.
