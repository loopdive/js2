---
id: 9586
title: "Intl knows 22 more locales, and a program gets those it names"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8873, 9333, 9549]
---

# Intl knows 22 more locales, and a program gets those it names

## Problem

`new Intl.NumberFormat("de").format(1234.5)` answers "1,234.5": the library of Intl has English alone. The data of a language is 350,000
characters, too much for every program to carry, and 7 MB for 22 locales in the repository.

## Implementation Plan

- `third_party/formatjs/import-locales.mjs` (new) writes the languages from the published packages of FormatJS alone, out of
  `import-data.mjs`, which needs tables that are not published. Both read the packages with `published.mjs`.
- `third_party/formatjs/pack-text.mjs` (new): the most frequent pair of characters becomes one character, again and again ("Re-Pair").
  `unpackText` reads the text in one pass when a constructor first needs it. English stays as it is, so nothing changes for a program without
  another language.
- `scripts/build-intl-library.mjs`: a part of the library that is the data of a locale carries its name.
- `src/compiler/intl-library.ts`: a string of the program that is a tag brings the locale that the lookup of ECMA-402 finds for it (`"de-CH"`
  brings `de`). A tag whose beginning is put together at run time brings none, as for the names of a library; the program then gets English.
- The collations of a locale come with its data. Those of the emoji, zhuyin and unihan are left out.

Locales: ar, ar-EG, de, en-GB, en-IN, es, fr, gv, hi, id, it, ja, ko, pl, pt, pt-PT, ru, sl, sr, th, zh, zh-Hant.

## Acceptance criteria

- The files of `intl402` that need a language pass in node (`tests/issue-8873`) and compiled.
- A program that uses one language does not carry another, and one without a tag has the library it had.
- The generated data of English is byte for byte what it was.

## Result

- `intl402` in node (1,186 files of ten constructors, with Temporal, 2026-12-25): 26 fail, 91 before. 10 need a second realm, 15 another
  calendar or its time zone, 1 the short form of an unusual tag.
- Known differences to node, which has a newer CLDR: a few day periods (`en-IN`, `ko`) and the zone in long Portuguese times.
