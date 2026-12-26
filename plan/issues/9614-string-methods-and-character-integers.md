---
id: 9614
title: "Prepared path: methods of texts are read from their entries, indices and sums of characters stay integers"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9030, 9296, 9558]
---

# #9614: what is left of a character in a scanner

## Problem

After #9558 TypeScript's scanner still spends 18 % of its time on finding `charCodeAt` and `codePointAt` in the table of
String.prototype, once per character (profile without inlining, 2026-12-25), and 18 % on conversions from and to f64 (profile
with inlining): the index of `charCodeAt` goes through a local, and `pos += charSize(ch)` adds a local that is always 0, 1 or 2.

## Implementation Plan

| Module (`src/backend/wasmgc/program/`) | Change |
|---|---|
| `string-method-cells.ts` (new) | the read of a literal method name asks the entry of String.prototype, kept in a global |
| `realm-cells.ts` (new) | entries of an object of the realm in globals, set at its start; taken out of `global-variable-cells.ts` (#9030), which now uses it |
| `integer-locals.ts` (new) | an f64 local that is only an index, or gets nothing but small constants, is an i32 |
| `small-integers.ts` | such a local counts as a small integer, and `a + b` of two small integers is one |
| `global-variable-slots.ts` | also has the slots of the methods of texts; keeps its name, which the boundary inventory protects |
| `receiver-helper-sites.ts` | `literalKeyOperands`, taken out of `wide-record-places.ts` |

An entry stays the same while the table grows. Deleting the method or making it an accessor marks the entry, and then the
search in the table answers as before.

Acceptance: every row of `tests/issue-9614-string-method-cells.test.ts` and of `tests/issue-9558-small-integers.test.ts` agrees with
node, and nothing gets measurably slower. Code quality: one way to keep entries in globals, one finder of literal keys.

## Result

Base: PR 9394 and PR 9428 merged (`97e364fb5b`), 2026-12-25, 4-core cloud box, Node 25.9.

| TypeScript 5.9.3 scan, parse, bind | sum of the best time per input, five processes in turns |
|---|--:|
| before | 771 ms |
| with #9597 and integers | 747 ms |
| with the entries as well | 741 ms |

After the review of #9597, in a second run: 752 ms before, 716 ms after. All answers are the same as Node's.

- Conversions from and to f64 went from 18 % to 3 % of the scanner's time.
- What is left in the scanner is mostly the call of functions held in variables (#9360).
- `pnpm run check:speed`: see #9597. The independent review found no wrong behaviour here.
