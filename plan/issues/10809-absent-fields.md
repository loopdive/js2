---
id: 10809
title: "A read of a field that a wide record lacks takes about as long as one that it has"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9496, 9683, 10804]
layer-budget-allow-output:
  count: 91
  reason: "2027-01-01: a new fast path, the table of shapes that lack a key; the proof is shared with arrays"
---

# #10809 — A read of a field that a wide record lacks takes about as long as one that it has

## Problem

Programs such as `tsc` ask objects for fields that only some of them have: `type.node`, `node.initializer`. For a wide
record without the key, a read searched its shape, then the table of the prototype, and then ran the general Get up the
chain: 30 ns in a loop where a field that exists takes 8 ns.

## Implementation Plan

- `src/backend/wasmgc/program/wide-record-absence.ts` (new) has the proof that two prototypes lack a key. It moves there from
  `wide-record-array-keys.ts`, which keeps its use for writes to arrays.
- The place of a literal key gets a table of 16 shapes that lack the key, made at the first miss. Each entry also knows the
  two prototypes and how many keys they had. A read compares the shape and these facts, and answers undefined.
- An entry is made only after the general Get answered undefined, so that keys with a value on a prototype cost nothing.

## Acceptance criteria

- An object or a prototype that gets the key, another prototype, a getter and a proxy in the chain show at once.
- Code quality: one proof of absence for arrays and records.

## Result

Native, linear memory, ns per object in a loop over 1,000 objects (2027-01-01, one run each):

| read | before | after |
|---|---|---|
| a field that all have | 8.4 | 8.3 |
| one that nobody has, one shape | 30.5 | 11.3 |
| one that nobody has, eight shapes | 29.2 | 11.6 |
| one that a part has, eight shapes | 25.2 | 11.4 |

`tsc` with this change is not measured yet.

The test of #10590 counted each read of an absent key as a slow one. It now expects the opposite. The one of #10644 failed
before this change too: loops over arrays have a reader of their own since an earlier change, which it did not know.
