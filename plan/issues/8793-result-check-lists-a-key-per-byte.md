---
id: 8793
title: "The test262 entry lists one key per byte of each finished module"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: testing
goal: performance
related: [8759]
---

# #8793: the test262 entry lists one key per byte of each finished module

`observeResult` in `src/test262/test262-prepared-entry.ts` keeps a copy of a compile result, so that evidence is only given for an unchanged one. For the
module's bytes it called `Reflect.ownKeys`, which makes one string per byte. `unchanged` did the same again for every question about the result.

That is 0.2 s for a module of 0.7 MB and 3.2 s with about 500 MB of memory for one of 6 MB, each time. A program on a compiled Temporal library
(#8759, PR 8706) has 6 MB.

## Implementation Plan

- The keys were listed for one reason: to notice a key somebody added to the byte array. `Object.preventExtensions` makes that impossible, so there is
  nothing left to look for. The entry made this array itself, so it has no other keys before.
- Prototype, buffer, offset, length and each byte are compared as before.
- Everything stays in `observeResult` and `unchanged`. The mixed handling of index keys and other keys goes away.
- Tests: the three cases that added a key to the bytes now check that it cannot be added.
- Done when the tests of the entry pass, and the check of a 6 MB module takes less than 0.1 s.

## Result

2026-12-23, main 295ffe8b08, standalone, IR path. Before and after, two rounds with two compiles each:

| | Before | After |
|---|---|---|
| Module of 0.69 MB: keys listed while compiling | 124 to 136 ms | 0 |
| the same module: one question about the result | 101 to 151 ms | 1 to 3 ms |
| 6 MB of bytes, the check alone | 3.2 and 3.5 s | below 2 ms |

The runner asks about each compiled file three to four times, so a file of 0.7 MB saves about half a second. The whole compile of that module took 11 to
17 s in both forms, too noisy (load 3 to 6) to show the difference.

A non-extensible byte array can be used as before. Checked in Node 22: `Buffer.from`, `structuredClone` with and without transfer, `postMessage`,
`WebAssembly.Module`, `writeFileSync`, `slice`, `set`. The scripts and tests that use `result.binary` only read it.
