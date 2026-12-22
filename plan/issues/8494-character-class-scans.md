---
id: 8494
title: "Test for white space with ASCII first, and measure steps of 16 bytes for identifiers"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: strings
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8493]
related: [7985]
origin: "Project lead, 2026-12-22: SIMD on the linear backend"
---

# #8494 — White space and identifiers

## Problem

`trim`, the scan of an identifier and the scan of white space and comments look at one character at a time. Shares of the
time on linear memory (#8493 has the method): `string/trim` 48 %, Acorn 7 % (`try-ascii-token-region` 4.7 %,
`scan-ascii-word` 2.2 %).

`isWsBody` asks up to 17 questions about each character, with no early way out. Nearly every character is ASCII, and there
only two are needed.

## Measured before the change

**How long the runs are**, by the tokens of Acorn, 2026-12-22:

| Text | Kind | Runs | 1 to 3 characters | 4 to 7 | 8 to 15 | 16 or more |
|---|---|---|---|---|---|---|
| `acorn.js` 8.16.0 | words | 16,248 | 18 % | 57 % | 19 % | 6 % |
| | white space | 20,171 | 76 % | 19 % | 4 % | 0 % |
| `typescript.js` | words | 516,262 | 10 % | 42 % | 29 % | 19 % |
| | white space | 658,900 | 78 % | 14 % | 8 % | 0 % |

**What 8 characters at a time would save**, hand-written Wasm that finds the end of every run, nanoseconds per run, thread
CPU time, median of 41 rounds in turns, machine under load. The set of characters is 128 bits, looked up with
`i8x16.swizzle`:

| Text | Kind | one at a time | 8 at a time | 8 at a time after the first 8 |
|---|---|---|---|---|
| `acorn.js` | words | 15.0 | 9.2 | 26.4 |
| | white space | 6.9 | 5.1 | 12.9 |
| `typescript.js`, first 2 million characters | words | 24.2 | 13.7 | 31.0 |
| | white space | 6.8 | 5.1 | 11.5 |

So it is faster, but there is little to win: 25,000 words at 6 ns are 0.15 ms of the 42 ms Acorn needs, 0.3 %. The other
time in the two functions goes into proving that the program did not replace `charCodeAt` and its like, not into looking at
characters.

## Implementation Plan

- `isWsBody` in `src/runtime/wasmgc/values/string-number-grammar.ts` asks for ASCII first: one comparison and one range
  there, the other eight ranges only above. Neighbouring characters become one range. Its users stay as they are: `trim`,
  `Number(text)`, `parseInt`, `parseFloat`, `BigInt(text)`. It is shared code, so both backends gain.
- **No `class` form of `sequence.scan`.** 0.3 % does not carry a third form with its helper. It is worth another look when
  loops of a program over `charCodeAt` are recognized as scans; then the numbers above are the starting point.

### Acceptance

- Each of the 65,536 characters is white space exactly where JavaScript says so, in `trim`, `Number` and `parseInt`, on both
  backends.
- No benchmark slower, no module larger. Acorn 23/23 and 2/2 on both backends.

## Result

**`string/trim`**, thread CPU time in ms per run, medians in turns, 2026-12-22, machine under load:

| | WasmGC | linear | WasmGC, `wasm-opt -O3` | linear, `wasm-opt -O3` |
|---|---|---|---|---|
| before | 0.819 | 0.922 | 0.842 | 0.886 |
| after | 0.523 | 0.662 | 0.540 | 0.586 |
| ratio | 0.64 | 0.72 | 0.64 | 0.66 |

V8 needs 0.130.

- In the other string and mixed benchmarks only the conversion of text to a number changed, and their loops do not call it.
- Every module is at least 44 bytes smaller, Acorn 154 bytes.
- Acorn: 23/23 files and 2/2 API cases on both backends.
- `tests/issue-8494-white-space.test.ts` covers all 65,536 characters.
