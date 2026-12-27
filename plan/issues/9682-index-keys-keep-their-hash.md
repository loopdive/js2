---
id: 9682
title: "Prepared path: index keys keep their text and hash, symbol keys are found by identity"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [8552, 9590, 9296]
---

# #9682: index keys and symbol keys

## Problem

A computed access such as `table[kind]` with a number on an ordinary object turns the number into text and hashes it, every
time from 16 on. A search for a symbol key hashes and compares like one for a text, although each symbol is one object. In the
CPU profile of the compiled tsc 5.9.3 (scan, parse and bind, 2026-12-26) `forEachChildTable[kind]` took 2.1 % and the start of
array loops 2.1 %.

## Implementation Plan

- The cache of index keys holds 0 to 1023 as hashed strings and fills itself on demand, like the texts of ToString
  (`KEPT_INDEX_TEXTS`). Both use one function (`keptText`), and the pool of 16 literals goes.
- `searchByIdentity` (`object-key-bodies.ts`) goes through a table by the identity of the key. The read of a well-known
  symbol's method (#9590) uses it.
- The array of keys starts empty in a module whose start ran at compile time, as the texts do (`withEmptiedArray`).

Acceptance: `tests/prepared-index-key-cache.test.ts`, `tests/issue-8552*` and `tests/issue-9590*` stay green. Code quality: one
cache mechanism for both kinds of text.

## Result

TypeScript 5.9.3, scan, parse and bind: 725 ms before, 689 ms after (sum of the best time per input, median of five processes,
alternating, 2026-12-26, on top of #9683).
