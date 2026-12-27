---
id: 10204
title: "A read of a literal key remembers the last object that is no wide record"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/typescript-compile
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9496, 9525, 9683, 9685, 9360]
---

# #10204 — Reads of a literal key from one object

## Problem

Counted 2026-12-27 in the compiled TypeScript 5.9.3 compiler (`scripts/typescript-compiler/run.mts checker`), one warm round
of its 7 programs: `__read_wide_key` answers 6.9 million reads of literal keys and takes 8 % of the time.

| where the key was | reads |
|---|---|
| in a remembered row of a wide record | 2,587,000 |
| in the table of an object that is no wide record, or of a function | 3,242,000 |
| elsewhere: methods of `Map` and of arrays | 723,000 |
| nowhere in the record | 281,000 |
| in a wide record, by the hash | 47,000 |

Nearly all of the second group ask one object each: `scanner.getTokenFullStart()` (502,000), `Debug.assert()` (335,000),
`Array.isArray` (202,000), the functions of the node factory. Every such read searches the table by the key's hash.

## Implementation Plan

- `wide-record-tables.ts`, `tableKeyRead`: the key's place remembers the object and the key's entry in its table. The next
  read compares the object and reads the entry. No other module changes, except for the two fields of the place
  (`wide-record-layout.ts`, `wide-record-places.ts`).
- Why this needs no invalidation: a table keeps the entry of a key and writes into it. A grown table takes over the
  entries. A deleted key's entry gets the tombstone flag, and a new one its own entry. An accessor has a flag too. The
  read tests both flags.
- A place keeps its object alive until the key is read from another one: at most one object for each literal key.

Not taken: the methods of `Map` and arrays from their prototypes. They are 10 % of these reads, and need the proof that the
object itself lacks the key.

Acceptance: `tests/issue-10204-one-holder.test.ts` answers as Node; the compiler gets faster.
