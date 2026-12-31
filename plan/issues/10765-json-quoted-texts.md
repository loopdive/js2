---
id: 10765
title: "JSON.stringify copies a text without escapes as a whole"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: performance
area: runtime
language_feature: strings, json
goal: performance
related: [8363, 9239, 10755]
origin: "Found while measuring JSON.stringify against V8 (project lead: overtake V8)."
---

# #10765 — Quoting a text

## Problem

`JSON.stringify(text)` with 11,000 characters took 133 µs, V8 9 µs. The quoting (`js.object.json-quote`) walks the text
twice, and each time asks each character up to eleven questions, although nearly every character stands for itself. The
writer of plain data (#9239) already asks the two questions that settle this first; the quoting of a single text did not.

## Implementation Plan

1. The test "stands for itself" moves from the writer of plain data to the shared steps on one code unit
   (`qQuoteBuilders` in `json-bodies.ts`), and so does appending a code unit. Both writers use them.
2. The first pass asks it first and only counts what escapes add. If they add nothing, the text is copied as a whole
   (`sequence.copy`). Otherwise the second pass asks it first too.
3. While there: the seven short escapes become one table instead of seven nested arms and two lists, the two directions of
   the search for a surrogate's partner one step, and the numbered locals a slot table.

## Acceptance criteria

- The same texts as node: all pairs of the units at the borders of each class, parts of longer texts, joined texts.
- No text gets slower: without, with few and with many escapes, short and long.
- Quality: the test exists once; `json-bodies.ts` gets shorter.

## Result

µs, fastest of 5 alternating processes, 2026-12-31, main 8d4994b2c1, equal results:

| Text | WasmGC before | after | linear before | after | V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 11,000 characters, no escape | 135.4 | 27.3 | 100.3 | 15.8 | 9.0 |
| 10,000 characters beyond Latin | 122.8 | 24.1 | 89.2 | 13.9 | 27.6 |
| 10,920 characters, every 91st a line break | 136.5 | 54.8 | 100.7 | 38.0 | 10.2 |
| 9,000 characters, a third of them escaped | 95.0 | 53.8 | 74.3 | 41.9 | 28.4 |
| 5,000 surrogate pairs | 130.1 | 65.7 | 101.6 | 61.5 | 42.0 |
| 200 texts of 5 to 7 characters | 27.0 | 14.8 | 22.7 | 12.4 | 9.5 |

- Lists and objects of texts use the writer of plain data, whose code is unchanged: 500 texts 23.7 and 23.3.
- `json-bodies.ts` has 285 lines instead of 501.
- test262: the 66 files on JSON pass on the IR path.
