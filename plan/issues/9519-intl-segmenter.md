---
id: 9519
title: "Intl.Segmenter: the characters, words and sentences of a text"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8873, 9333, 9517]
---

# Intl.Segmenter

## Problem

`Intl` has every constructor but `Segmenter`. It is step 3 of #9333, and the 79 files of `intl402/Segmenter` fail without it.

## Implementation Plan

| What | Where |
| --- | --- |
| Classes of characters (Unicode 17.0.0), packed in runs of five letters | `scripts/generate-intl-break-data.mjs` → `src/stdlib/intl/break-data.ts` |
| The rules of Unicode Annex 29 for the three kinds of breaks | `src/stdlib/intl/text-breaks.ts` |
| The constructor, its segments and their iterator | `src/stdlib/intl/segmenter.ts` |
| Own modules in the library of `Intl` | `scripts/build-intl-library.mjs`, one helper for `Locale` and `Segmenter` |

FormatJS has a `Segmenter` of large regular expressions. The tables are smaller, and a segment is found from its start alone, so an iterator
keeps two numbers.

Quality: the locale matching, the reading of options and the slots are those of `Locale`; `toOptions` moves to the shared place.

## Results (2026-12-25)

- 72 of the 79 files pass compiled (IR path, standalone, main c907add871 with #9517 and this change), 77 in node. Two need a second
  realm. The other five fail for `ListFormat` and the rest of `Intl` too, by causes outside the library: three define accessors on
  `Object.prototype` (`options-undefined.js`, `options-toobject.js`), two read a locale list with a getter (`locales-invalid.js`).
- 20,000 random texts for each kind of break have the breaks of node 25 (Unicode 17), but for the differences below.
- A program with `Intl.Segmenter` gets 37 KB of tables. Programs without it do not change.

## Known differences to node

The rules of the annex apply without a dictionary, which ECMA-402 allows.

- Thai, Lao, Burmese and Khmer have no spaces between words: each letter is a word of its own here.
- Node also takes words of Chinese, Japanese and Korean from its dictionaries: `々` stands alone, and Hangul is apart from letters beside it.
- Node says for some words that end in a mark that they are not like a word, and takes `__` for a word.

## Acceptance criteria

- [x] The files of `intl402/Segmenter` pass in node, but for two that need a second realm; the rest that fail compiled have a cause of their own.
- [x] The breaks are compared with those of node.
- [x] Programs that do not name `Segmenter` do not get its tables.
