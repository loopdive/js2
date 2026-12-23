---
id: 8506
title: "Prepared IR path: a long-lived Map or Set gives back the memory of removed entries"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: keyed-collections
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8482]
related: [7933, 8481]
---

# #8506 — a long-lived Map or Set gives back the memory of removed entries

## Problem

A keyed collection's `[[Keys]]` and `[[Values]]` vectors only grow (#7933). A removed entry keeps its place, with a
tombstone as its key, because iterators and `forEach` hold an absolute entry index. A cache that adds and removes one
entry per request keeps two array slots for every entry it ever had. `clear` keeps them too. This follows from the code
of `realm-collection-bodies.ts`; the memory itself has not been measured.

## Idea (not agreed)

1. **The leading removed entries.** #8482 counts them (`first`). Drop them from both vectors once they are more than
   half, and keep how many were dropped, `base`: an entry's index stays `base + position`, so open iterators and the
   hash index stay valid. This bounds a queue and an LRU cache, and `clear`.
2. **Removed entries in between.** Moving entries changes their indexes, so open iterators would need a translation.
   One way: the collection keeps a list of its compactions, and an iterator that is behind applies them at its next
   step. To decide only after 1 is measured.

## Acceptance

An LRU cache of 1,000 entries has bounded memory over 1,000,000 steps; an open iterator and `forEach` give Node's answer
across a compaction; no slower than #8482 on its own measurements.
