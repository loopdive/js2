---
id: 8734
title: "Prepared IR path: DataView's BigInt accessors (getBigInt64, getBigUint64, setBigInt64, setBigUint64)"
status: done
completed: 2026-12-23
pr: 8707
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
related: [7932, 8377, 8547, 8653]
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
   BigInt arrays (#8653, PR 8690) need the same conversion; whichever lands second folds the two into one.
3. `src/ir/program/dynamic-buffer.ts`: `dataViewMethod` stays one builder; the conversion of a set's value is ToBigInt
   (`bigintOf`, #8502) or ToNumber.
4. A name of one of the four brings the program's BigInt family (`source-plain-objects.ts`), as `split` brings arrays;
   the two contracts are reserved only where a program reads or writes such an element.
5. The members move out of `realm-unlisted-members.ts` (#8547), which keeps Float16's two.

### Acceptance criteria

- Reads and writes at the edges of 64 bits, signed and unsigned, in both byte orders, agree with node; the conversions
  run in the specification's order, before the bounds check.
- No second byte loop, no second ToBigInt, no arm per element type.
- A program that names none of the four keeps its size. Only a program that lists the keys of `DataView.prototype`
  grows, by the four names (52 bytes). The four selectors stand with the later buffer functions, past the second
  `%Object%`, so no selector up to there moves; only programs that name a later one change bytes.

## Results

2026-12-23, 690e34b0dd (this change on #8502 at bd6f737f67), Prepared path, target standalone:

| list | #8502 | this issue |
|---|---|---|
| the 336 test262 files that use a BigInt | 163 pass | 186 pass, none lost |
| 640 control files | 402 pass, 238 skipped | the same |

All 23 are files of the four accessors that use a BigInt literal. The four accessors' directories have 69 files, most of
them outside that list. Review of 2026-12-23, d59bd33597: none passes before, 61 after. The eight open ones:

- `resizable-buffer.js`, four: resizable buffers.
- `immutable-buffer.js`, two (setters): immutable buffers.
- `toindex-byteoffset-errors.js`, two (getters): the offset is a BigInt, #8378.

In a program that also names one of the four, the Number accessors are about 12 % slower (review), as beside any BigInt
literal.

Every answer of `tests/issue-8734-bigint-data-view.test.ts` is node's.

## Not done

- `BigInt64Array` and `BigUint64Array`: #8653.
- An offset that is a BigInt, and `Number(view.getBigUint64(0))`, stop at ToNumber's named abort until #8378.
