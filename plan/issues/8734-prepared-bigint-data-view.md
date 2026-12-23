---
id: 8734
title: "Prepared IR path: DataView's BigInt accessors (getBigInt64, getBigUint64, setBigInt64, setBigUint64)"
status: in-review
assignee: ttraenkler/claude-lead
created: 2026-12-22
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8502]
related: [7932, 8377, 8547, 8744]
---

# #8734 — DataView's BigInt accessors on the Prepared path

## Problem (measured)

2026-12-23, on #8502 (census of the 336 test262 files that use a BigInt, target standalone): none of the 26 files of
DataView's four BigInt accessors passes. The realm's DataView has no such member, so the first read answers `undefined`
or stops at a named abort.

## Implementation Plan

1. `src/runtime/contracts/realm-buffer-family.ts`: `BIGINT_ELEMENTS` beside `DATA_VIEW_ELEMENTS`. Every accessor is a
   row of the one table `DATA_VIEW_ACCESSES`, which says for each whether its values are BigInts.
2. `src/runtime/wasmgc/values/bigint-element-bodies.ts` (new, one concern): 64 raw bits to a canonical BigInt and back,
   and the two bodies `data-view-get-bigint` / `data-view-set-bigint`. The bytes, the bounds check and the byte order
   are the ones of `realm-buffer-bodies.ts` (`viewWindow`, `readBits`, `writeBits`), exported instead of copied. The
   BigInt arrays (#8744) take the same conversion.
3. `src/ir/program/dynamic-buffer.ts`: `dataViewMethod` stays one builder; the conversion of a set's value is ToBigInt
   (`bigintOf`, #8502) or ToNumber.
4. A name of one of the four brings the program's BigInt family (`source-plain-objects.ts`), as `split` brings arrays;
   the two contracts are reserved only where a program reads or writes such an element.
5. The members move out of `realm-unlisted-members.ts` (#8547), which keeps Float16's two.

### Acceptance criteria

- Reads and writes at the edges of 64 bits, signed and unsigned, in both byte orders, agree with node; the conversions
  run in the specification's order, before the bounds check.
- No second byte loop, no second ToBigInt, no arm per element type.
- A program that names none of the four keeps its bytes.

## Results

RESULTS

## Not done

- `BigInt64Array` and `BigUint64Array`: #8744.
- An offset that is a BigInt stops at ToNumber's named abort until #8378.
