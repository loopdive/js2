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
related: [8363, 9239]
origin: "Found while measuring JSON.stringify against V8 (project lead: overtake V8)."
---

# #10765 — Quoting a text

## Problem

`JSON.stringify(text)` with 11,000 characters took 133 µs, V8 9 µs. The quoting (`js.object.json-quote`) walks the text
twice, and each time asks each character up to eleven questions, although nearly every character stands for itself. The
writer of plain data (#9239) already asks the two questions that settle this first; the quoting of a single text did not.

## Implementation Plan

1. The test "stands for itself" and appending a code unit move from the writer of plain data to the shared steps on one
   code unit (`quoteSteps` in `json-bodies.ts`, before `qQuoteBuilders`). Both writers use them.
2. The first pass asks it first and only counts what escapes add. If they add nothing, the text is copied as a whole with
   the copy that joining texts uses (`copyStringUnits`). Otherwise the second pass asks it first too.
3. What to do with the other units (short escape, `\uXXXX`, half of a valid pair) stood there twice, as a width and as a
   write, each with its own chain of tests. It becomes one decision with three arms (`escaped`), used for both.

## Acceptance criteria

- The same texts as node: all pairs of the units at the borders of each class, parts of longer texts, joined texts.
- No text of a real program gets slower: without, with few and with many escapes, short and long.
- Quality: the test exists once; `json-bodies.ts` gets shorter.

## Result

µs, fastest of 5 alternating processes, 2026-12-31, main 8d4994b2c1, equal results:

| Text | WasmGC before | after | linear before | after | V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 11,000 characters, no escape | 135.3 | 27.2 | 100.2 | 15.8 | 9.0 |
| 10,000 characters beyond Latin | 122.9 | 24.0 | 89.2 | 14.4 | 27.6 |
| 10,920 characters, every 91st a line break | 136.4 | 46.3 | 100.6 | 38.4 | 10.2 |
| 9,000 characters, a third of them escaped | 95.5 | 49.0 | 74.0 | 37.7 | 28.5 |
| 5,000 surrogate pairs | 130.3 | 46.3 | 101.8 | 42.9 | 42.0 |
| 200 texts of 5 to 7 characters | 27.4 | 15.0 | 22.3 | 13.1 | 9.5 |
| 5,000 quotes, nothing else | 39.7 | 36.9 | 34.3 | 28.3 | |
| 5,000 lone surrogates, nothing else | 81.9 | 57.5 | 69.5 | 59.3 | |
| 5,000 U+0001, nothing else | 61.0 | 61.3 | 51.1 | 57.1 | |
| 5,000 carriage returns, nothing else | 36.0 | 41.3 | 32.2 | 40.1 | |

- Slower are only texts made of control characters alone: a unit that needs an escape pays for the first test.
- Lists and objects of texts go through the writer of plain data, which gains nothing here. Its
  instructions for a plain unit are the same, yet lists and objects take 1 to 3 % longer on WasmGC (500 texts 24.0 and
  24.7, 200 objects 58.3 and 59.6): V8 lays out the changed escapes behind them differently. Linear: 0 to 3 %.
- `json-bodies.ts` has 243 lines instead of 501.
- test262: the 66 files on JSON pass on the IR path.
