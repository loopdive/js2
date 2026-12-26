---
id: 9746
title: "BigInt.prototype.toLocaleString exists without Intl, and the likely subtags of every language"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [7732, 8843, 9242, 9606, 9624, 9724]
# 2026-12-26: generated text of the library, as long on main; only one of its lines changes. The catalog of the realm: the selector of the
# new method, which has to stand at the end of its table.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  - src/stdlib/generated/intl-library.ts
---

# The single files of `intl402` that fail for a cause of their own

## Problem

After #9724, seven files of `intl402` outside the cross-realm ones fail:

| Files | Cause |
|---|---|
| 2 of `BigInt/prototype/toLocaleString` | a program without the library of Intl reads `Object.prototype.toLocaleString`: `BigInt.prototype` has no method of that name |
| 4 of `DurationFormat` | `BigInt(x)` of whole numbers beyond 64 bits; fixed by #9624 |
| `Locale/prototype/minimize/removing-likely-subtags-first-adds-likely-subtags.js` | the table leaves out the 6,600 languages whose code has three letters and that CLDR names nowhere else, among them `aae` |

## Implementation Plan

- The catalog of the realm already lists the method. `BIGINT_PROTOTYPE_METHODS` gets it, and `localeStringRungs` a rung beside that of
  `Number.prototype`.
- `bigintToLocaleString` in `src/ir/program/dynamic-bigint.ts`: thisBigIntValue, its decimal digits, and `localeText`, which writes the
  groups of `Number.prototype.toLocaleString` (#9242). That one asks the number only for its sign, so a BigInt passes its own.
- `scripts/generate-intl-stdlib-data.mjs` writes the likely subtags of every language. The filter goes.

Quality: no second formatter; the shared one names the method of its abort by its owner. No new runtime function.

## Result

Measured on 2026-12-26 on main c1943e2d28 with this change:

- The seven files pass, with 71 others of the same directories (`BigInt/prototype`, `Locale`, `getCanonicalLocales`).
- `tests/issue-9746-last-intl-cases.test.ts` agrees with node on the property, on large, negative and boxed numbers, on arrays and on wrong
  receivers.
- The table of languages grows from 27 to 55 KB in the source and by 77 KB in a program, which holds each character in two bytes. Every
  program with `Intl` has it: one with `Intl.Locale` alone grows from 656 to 732 KB, one with a formatter has over 1.1 MB.
- The selector of the method is appended, so programs without BigInt keep their bytes.
- `BigInt.prototype.toLocaleString.call(x, "de-DE")` without the library of `Intl` stops with the reason, as the method of Number does; it
  answered without groups before. A call `x.toLocaleString("de-DE")` gets the library.
- `tests/native-intrinsic-selector-order.test.ts` failed on main already, on its hash. The hash is that of main now.
