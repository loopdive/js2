---
id: 9683
title: "Prepared path: named properties of arrays by the place of the last access"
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
related: [9525, 9496, 9590, 9593]
---

# #9683: named properties of arrays

## Problem

TypeScript's arrays of nodes carry `pos`, `end`, `hasTrailingComma` and `transformFlags`. An array is no wide record, so each of
these accesses with a literal key misses the shape (#9525) and takes the general operation: `js.object.set` from arrays is 1.9 %
of scan, parse and bind, and the walk over both prototypes for each new property is part of it. The accesses of literal keys
also ran a second test for fields first (`fused-property-read.ts`), which never answers where the place does.

## Implementation Plan

- `wide-record-array-keys.ts` (new): `__write_array_key` stores into the array's own table. A new property needs the proof that
  neither %Array.prototype% nor the object above it has the key. The place of the key remembers that proof in a shape without a
  parent (`PLACE.array`), as `wideAppends` does for records, and `unchangedPrototypes` checks it for both.
- `wide-record-tables.ts` (new): `tableKeyRead` reads an own data property from the table of any object or function, by the identity of the key, before the
  general read.
- `usePlaces` leaves out `length` and keys that begin with a digit for writes: an array keeps those elsewhere.
- Where places are used, the separate field test goes.

Acceptance: `tests/issue-9683-array-keys.test.ts` agrees with node on frozen, sealed and subclassed arrays, setters and constants on
both prototypes, changed prototypes, holes, typed arrays, proxies and `arguments`. Code quality: one search by identity (#9682)
and one check of the prototypes for all users.

## Result

TypeScript 5.9.3, scan, parse and bind: 721 ms before, 682 ms after (setup as in #9682).
