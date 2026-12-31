---
id: 9792
title: "Prepared path: a site reads the usual typed array elements without a call, and writes convert the index once"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
goal: performance
depends_on: [9058]
related: [9036, 9058]
---

# #9792: the usual typed array elements without a call

## Problem

With #9058 a site asks one function for a Number element. That function has an arm for each of the nine element types, so
an engine never inlines it, and it converts the index from f64 to i32 three times. fastest-levenshtein spends 35 % of its
time in the two functions, crc-32 24 %.

`js.object.typed-array-get` and `-set` hold the same nine arms a second time.

## Implementation Plan

All in `src/runtime/wasmgc/values/realm-typed-array-bodies.ts`, reserved and filled in `native-realm-buffers.ts`:

- One read of an element at a valid i32 index holds the nine arms. `js.object.typed-array-get` and the read contract of #9058
  call it. The read contract keeps arms of its own for `Uint8`, `Int32`, `Uint32` and `Float64` only: short enough for V8 to
  inline (below 500 bytes). The shared function has two callers, so Binaryen does not inline it back.
- `js.object.typed-array-set` calls the write function of #9058 instead of a second copy of its arms. The write contract stays
  as it is: its function is too long to inline even with four arms, and a call behind the arms made other types 30 % slower.
- The index is converted once.
- The question for an ordinary array in front of a read goes: the brand test answers it just as early.

Acceptance: `tests/issue-9058-*` (every kind, key, value and receiver against Node, on both backends) stays green; no access
gets slower; no second general copy of the arms.

## Result

ns per access, 2026-12-26, Node 22, 1,024 elements in a loop, least of 40 runs, base b9e4d8837:

| Access | before | after |
| --- | ---: | ---: |
| ordinary array read | 6.1 | 6.1 |
| Uint8Array read | 9.1 | 7.3 |
| Int16Array read | 9.7 | 8.9 |
| Int32Array read | 10.7 | 8.7 |
| Uint32Array read | 15.4 | 13.3 |
| Float32Array read | 12.0 | 11.1 |
| Float64Array read | 13.3 | 11.3 |
| ordinary array write | 13.6 | 13.8 |
| Uint8Array write | 12.4 | 11.2 |
| Int16Array write | 12.9 | 11.0 |
| Int32Array write | 13.2 | 11.4 |
| Uint32Array write | 13.0 | 11.2 |
| Float32Array write | 13.3 | 11.3 |
| Float64Array write | 13.7 | 11.7 |
| checksum loop, two reads | 32.7 | 19.1 |

This program: 97,965 to 96,536 bytes.

npm sample calls, both builds in one process: fastest-levenshtein 1.04x twice, crc-32 1.09x and 1.03x, ieee754 1.06x and 1.02x,
seedrandom 1.03x; base64-js, dequal, md5 and pako within 1 %. Each of the eight programs is 240 to 1,450 bytes smaller.

In a program that also holds BigInt arrays the read contract was 519 bytes, too long to inline. The test for BigInt elements
moved into the shared functions: 494 bytes, checksum loop 32.6 to 19.0 ns. There are only 6 bytes left, so whoever adds to
the contract should check with `node --trace-wasm-inlining`.

A review with fresh context found that limit, and no wrong result: all element types with 18 keys and 11 values, resizable,
detached and immutable buffers, subclasses and prototypes, against Node or the build before. Its remarks on names and
comments are worked in. It measured `from`, `map`, `set`, `forEach`, `for-of`, `reverse` and `Atomics.store` within 4 %.
