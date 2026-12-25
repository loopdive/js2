---
id: 9144
title: "Prepared IR path: at, isWellFormed and toWellFormed of a value without a type"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7693, 8056, 8859]
assignee: "ttraenkler/npm-corpus"
loc-budget-allow:
  # 2026-12-24: +3, one row per method in the list of native String methods, as its siblings have.
  - src/runtime/contracts/native-realm-catalog.ts
---

# Three String methods the realm held and could not run

Where nothing says that `text` is a string, `text.at(-1)` ended with "call through a value of a built-in the
realm cannot call" (npm sample calls, 2026-12-24: smol-toml calls
`toWellFormed` and `isWellFormed`). The realm held these methods by name and had no algorithm for them. A typed string was served by the
direct call's helper.

## Implementation Plan

- `padStart` and `padEnd`, planned here too, landed on their own with #9135 (`dynamic-string-pad.ts`).
- `src/ir/program/dynamic-string-code-point.ts`: `codePointAt` and `at` are one shape, an answer at an index and
  `undefined` elsewhere; `at` counts from the end where the index is negative.
- `src/ir/program/dynamic-string-well-formed.ts` (new): one scan for lone surrogates for both methods, over the code
  points of `string-operands.ts`, which names its surrogate constants for it.
- `src/ir/program/string-method-algorithms.ts`: three rows. `native-realm-catalog.ts`: the three names are native.

Left out: `normalize` and `localeCompare`, which need Unicode tables.

Acceptance: `tests/issue-9144-string-methods.test.ts` agrees with Node; the sample calls of ini and smol-toml are right.

## Result

As planned. ini 2 of 2 and smol-toml 2 of 2 sample calls right (1 of 2 each before; ini needs #9135 alone). date-fns' `format` pads too, but
stops earlier, at `new date.constructor(value)`; that is a cause of its own.
