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
related: [7985, 3899]
# Also related: 8517 (one list of white space characters), not in main yet.
origin: "Project lead, 2026-12-22: SIMD on the linear backend"
---

# #8494 — White space and identifiers

## Problem

`trim`, the scan of an identifier and the scan of white space and comments look at one character at a time. Shares of the
time on linear memory (#8493 has the method): `string/trim` 48 %, Acorn 7 % (`try-ascii-token-region` 4.7 %,
`scan-ascii-word` 2.2 %).

`isWsBody` makes 16 comparisons for each character, with no early way out. Nearly every character is ASCII, and there three
are enough.

## Measured before the change

**How long the runs are**, by the tokens of Acorn, 2026-12-22:

| Text | Kind | Runs | 1 to 3 characters | 4 to 7 | 8 to 15 | 16 or more |
|---|---|---|---|---|---|---|
| `acorn.js` 8.16.0 | words | 16,248 | 18 % | 57 % | 19 % | 6 % |
| | white space | 20,171 | 76 % | 19 % | 4 % | 0 % |
| `typescript.js` | words | 516,262 | 10 % | 42 % | 29 % | 19 % |
| | white space | 658,900 | 78 % | 14 % | 8 % | 0 % |

**What 8 characters at a time would save**, hand-written Wasm that finds the end of every run, nanoseconds per run, thread
CPU time, median of 41 rounds in turns, machine under load. The runs come from a regular expression over the whole text, so
words inside comments and strings count, too. The set of characters is 128 bits, looked up with `i8x16.swizzle`:

| Text | Kind | one at a time | 8 at a time | 8 at a time after the first 8 |
|---|---|---|---|---|
| `acorn.js` | words | 14.5 | 9.3 | 14.5 |
| | white space | 7.3 | 5.1 | 7.0 |
| `typescript.js`, first 2 million characters | words | 24.5 | 13.8 | 18.8 |
| | white space | 7.1 | 5.1 | 7.2 |

So it is faster, but there is little to win. Were it free, looking at the characters of Acorn's 16,248 words and 20,171 gaps
would save 0.38 ms of the 42 ms a parse needs, 0.9 %. In steps of 8 it saves 0.13 ms, 0.3 %. The 981 comments of `acorn.js`
hold 16 % of its characters, and two thirds of them have 16 or more; the review estimates 0.2 % of a parse for them. That is
not measured.

The two functions take 7 % of the time, about 2.9 ms, so most of it goes elsewhere. Where, is not measured either. A likely
place is the proof that the program did not replace `charCodeAt` and its like.

## Implementation Plan

- `isWsBody` in `src/runtime/wasmgc/values/string-number-grammar.ts` asks for ASCII first: one comparison and one range
  there, the other eight ranges only above. Neighbouring characters become one range. Its users stay as they are: `Number(text)`,
  `parseInt`, `parseFloat`, `BigInt(text)` and, on the Prepared path, `trim`. It is shared code, so both backends gain. The
  ordinary path has its own test for `trim`, which asks for ASCII first since #3899.
- **No `class` form of `sequence.scan`.** 0.3 % does not carry a third form of the operation with its helper. It is worth another look when
  loops of a program over `charCodeAt` are recognized as scans; then the numbers above are the starting point.

### Acceptance

- Each of the 65,536 characters is white space exactly where JavaScript says so, in `trim`, `Number`, `parseInt` and
  `parseFloat`, on both backends.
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
- The array benchmarks were not measured. They contain no call of the test for white space in a loop.

**Left for #8517:** the list of white space characters is written down five times, here, in `src/stdlib/strings.ts`, in both
parsers of regular expressions and in `RegExp.escape`. All five agree.
