---
id: 9426
title: "split, indexOf and their siblings are slower than in V8"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: runtime
language_feature: string-methods
goal: performance
sprint: current
related: [8493, 8513, 9320, 9152]
---

# Text methods on the performance page

`benchmarks/results/latest.json` (main, 2026-12-25 12:25Z) shows about 15 rows slower than V8. The worst were
`string/split` (4.3 times V8's time) and `mixed/csv-parse` (3.1 times). `fibonacci`, `substring` and `trim` are left to
PR 9225 (#9320), which already fixes them.

## Implementation Plan

Measured with a profile per function on main 2ccbcec4f1, Node 25.7.0:

1. `split` called `indexOf` for every piece and appended every piece to the array through a call. Both now stand in the
   loop: the search is the shared scan, and the pieces are gathered in a sequence that `gatherFreshArray`
   (`dense-array-bodies.ts`) hands to the array at the end. It grows its sequence with the code the append uses.
2. V8 answers a repeated `split` of a literal from a cache. `string-split-memo.ts` keeps the pieces in the string
   itself, in the two fields a hashed string had without a use on the Prepared path. The first split of a string notes
   its separator, the second by the same one keeps the pieces, later ones copy them into a new array. Neither field is
   ever replaced, so a string by several separators pays once, and a literal cannot fill linear memory. Nothing to
   bound or to clear: the pieces go when the string does.
3. The definition of the scan `search` (`sequence-scans.ts`) looks at four places per pass and adds the start once.
4. `flatStringParams` puts the flat strings into locals of their own type. Before, five bodies cast the same string
   once per field they read, by way of `castFlatReads`; they no longer need it.
5. `benchmarks/harness.ts` timed linear memory with one call per sample, from the time when its memory was never given
   back. Since #8513 it is, so all lanes are timed the same way.

Quality criterion: no second search loop, one piece of code that moves elements to a larger sequence, `castFlatReads`
only where strings are flattened in place.

## Result

2026-12-25, fastest of 12 samples, Node 25.7.0, x64 cloud box, milliseconds per call (base e2e8a41cca -> this change;
the lower of two runs):

| program | V8 | WasmGC | linear memory |
| --- | --- | --- | --- |
| `string/split` | 0.25 | 1.16 -> 0.39 | 1.67 -> 0.29 |
| `mixed/csv-parse` | 0.30 | 0.84 -> 0.65 | 1.15 -> 0.60 |
| `mixed/text-search` | 0.29 | 0.64 -> 0.42 | 0.50 -> 0.50 |
| `string/replace` | 0.067 | 0.098 -> 0.069 | 0.058 -> 0.064 |
| `string/indexOf` | 0.014 | 0.013 -> 0.011 | 0.014 -> 0.012 |

`startsWith`, `substring` and `trim` stay as they were. A search for a rare character in 320 characters takes 159 ns
instead of 381 on WasmGC. Splits by separators that change or are made at run time cost the same as before within the
noise.

- `tests/issue-9426-repeated-string-split.test.ts` compares both backends with Node and checks that linear memory stays
  as large as it is after five calls.
- 474 of 477 test262 files for `split`, `indexOf`, `includes`, `lastIndexOf`, `startsWith`, `endsWith`, `substring`,
  `slice`, `substr`, `repeat`, `search` and `match` pass on the IR path; the other three fail on main too.
- `check:speed`: Octane and Acorn between 1.04 times as fast and 1.03 times as long.
- A fresh-context review found that the first version of the memo, which replaced its pieces, filled linear memory and
  slowed down splits by alternating separators; the slots numbered by hand; and the second copy of the growth code. All
  are fixed.

Tried without gain: case conversion without a branch, with four characters per pass, and with one test for all of them.
A program with nothing but the allocation of the result takes 17 of its 38 ns.

Not done: `array/find` (1.6 times V8) runs a loop of five instructions; V8 compares small integers there, we compare
doubles.
