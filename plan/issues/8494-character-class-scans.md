---
id: 8494
title: "Skip white space and identifiers in steps of 16 bytes on linear memory"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
language_feature: strings
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8493]
related: [7985]
origin: "Project lead, 2026-12-22: SIMD on the linear backend"
---

# #8494 — Skip white space and identifiers in steps of 16 bytes

## Problem

`trim`, the scan of an identifier and the scan of white space and comments look at one character at a time. Shares of the
time on linear memory (#8493 has the method): `string/trim` 48 %, Acorn 7 % (`try-ascii-token-region` 4.7 %,
`scan-ascii-word` 2.2 %).

## Implementation Plan

- A third form of `sequence.scan` (#8493): `class`, operands `a, aStart, count`, result the number of elements from
  `aStart` that belong to a set. The set is part of the operation: 128 bits, one per ASCII character. Any other character
  ends the scan; its caller decides about it, as today.
- Linear memory narrows 8 characters to bytes and looks them up in two tables of 16 bytes (`i8x16.swizzle`): one by the low
  four bits, one by the high four. The tables follow from the set.
- Users: `string-whitespace.ts` (`trim`), `advance-ascii-prefix-body.ts` (words), `scan-proven-trivia.ts`.
- Measure first: identifiers and gaps in source text are short, often below 8 characters. The step must not cost the
  short case. If it does, the scan starts one by one and changes over after 8 characters.
- `trim` from the end needs the scan backwards. Add it only if the measurement of `trim` asks for it.
- Change of case (38 % of `string/case-convert`) writes characters and is no scan. Decide after this issue.

### Acceptance

As #8493, with every ASCII character in and outside each set and with characters above 127 at each place.
