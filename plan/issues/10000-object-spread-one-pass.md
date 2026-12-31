---
id: 10000
title: "`{ ...object }` searches each property twice and inserts it on its own"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: object spread
goal: performance
related: [9888, 9944, 9968, 9979]
---

# #10000 — `{ ...object }` in one pass

## Problem

Programs that leave the old state as it is copy it: `state = { ...state, count: state.count + 1 }`. In 5,819 distinct source
files of npm packages (the `node_modules` of this repository, 2026-12-27) there are 956 object spreads, against about 340
copies of a whole list and 25 of `a = [...a, x]`. A spread of four properties took 1.0 to 1.8 µs, 12 to 30 times as long as in
V8. By profile, 60 % is the list of the keys and the two searches for each, and 25 % the insertion of each.

## Implementation Plan

- `js.object.try-copy-own` (`src/runtime/wasmgc/values/plain-own-copy.ts`): where the source is a plain object that lost no
  property and holds only enumerable data properties, and the target has none yet, the copy gets a table with the same
  places: no key is hashed or compared. Reading those runs no code. Anything else answers false before any change, and the
  specified steps run (`dynamic-copy-properties.ts`).
- Reused: the test for a plain object and the scan over its entries (`plain-own-entries.ts`, #9968), and the entry of a new
  data property (`freshOrdinaryDataEntry`), which now also takes the number it was created by from code of several steps.
- The passes that give objects of constructors another form (`compact-records.ts`, `wide-records.ts`, `receiver-layout.ts`)
  leave a program alone that replaces the table of an object in an unknown place. They get to know this one
  (`mayReplaceTable`): the target never had an entry that something could still refer to.
- The body is neutral, so WasmGC and linear memory get the same change.

Acceptance: the same answers as Node on both backends for getters, index keys, Symbols, deleted, read-only and hidden
properties, proxies, prototypes with setters; no second copy of a test or scan; programs with a spread keep their records.

Not here: a spread behind other properties (`{ x, ...a }`, the `b` of `{ ...a, ...b }`), `Object.assign`, whose [[Set]] can
meet a setter of a prototype, and `{ a, ...rest } = o`.

## Test Results

µs per call, a source of four properties, best of 15 runs of 100 calls, Node 22, one container, 2026-12-27:

| | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| `{ ...s }` | 0.04 | 1.60 | 0.11 | 1.06 | 0.12 |
| `{ ...s, b: k }` | 0.05 | 1.71 | 0.19 | 1.15 | 0.18 |
| `o = { ...o, a: o.a + 1 }` | 0.04 | 1.59 | 0.13 | 1.06 | 0.13 |
| `{ ...s, ...e }` | 0.09 | 2.44 | 0.96 | 1.65 | 0.71 |

`tests/issue-10000-object-spread.test.ts`: 27 programs on both backends answer as Node does.
The same for objects without a table: a program of compact records and one of wide records.

## Review

A review with fresh context compared 180 random and 39 written programs with Node on each backend and found no difference. It
found that one `{ ...x }` anywhere switched off the compact and wide records of the whole program, which made the wide program
of #9448 2.2 times slower (1,381 to 3,119 ms). Repaired as planned above: 1,430 ms without and 1,445 ms with a spread.
