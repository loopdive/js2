---
id: 9593
title: "Prepared path: the length of an array comes from the array, and `call` of a built-in from Function.prototype"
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
related: [9448, 9496, 9525, 9296]
---

# #9593: two reads that miss every shortcut

## Problem

CPU profile of the compiled TypeScript compiler (tsc 5.9.3, scan, parse and bind, 2026-12-25):

- `array.length` is a search in the array's property table, about 1.5 % of the time. The array holds the entry of its
  `length` in a field of its own (#8536), and no array ever changes that entry.
- `hasOwnProperty.call(map, key)` is 1.6 %. The guarded read from Function.prototype (`js.object.try-read-function-prototype-data`)
  refuses every built-in, because some have another parent, and the whole lookup answers.

## Implementation Plan

- `array-method-reads.ts` becomes `array-reads.ts`. It replaces the general read of a literal `length` by a read of the
  array's field, beside `push` and `pop`, in both general reads (with and without the mark). What is no array takes the
  read that was there, with the literal key, so that the remembered slots of wide records (#9496) still apply.
- `hinted-data-get.ts`: a built-in's parent counts where it is %Function.prototype% and the realm knows all the built-in's
  keys. `branchOnBuiltinWhere` replaces the two tests of a built-in's carrier.
- `literalKeyOperands` (`receiver-helper-sites.ts`) finds the literal key of an operand, for this pass and
  `wide-record-places.ts`, which had it written out.

Acceptance: every row of `tests/issue-9593-array-length-and-call.test.ts` agrees with node, and nothing gets measurably
slower. Code quality: one pass for the reads of arrays, one function for literal keys.

## Result

