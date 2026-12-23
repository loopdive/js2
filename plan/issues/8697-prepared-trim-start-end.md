---
id: 8697
title: "Prepared path: String.prototype.trimStart and trimEnd end at the run-time abort"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-linear-neutral
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: strings
goal: ir-full-coverage
sprint: current
parent: 7914
related: [7693, 8056, 8517]
# One row per method in the table of realm callables with the maker the three trim rows share, and the two names in the catalog.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8697 — `trimStart` and `trimEnd` on the Prepared path

## Problem

On main 4d55a254a3 (`standalone`) `s.trimStart()` of an untyped `s` compiles and traps: `member read 'trimStart' of a string
needs String.prototype's properties`. On a string the checker knows, the function is refused: `method call .trimStart(...) on
string not in slice 4`. The same for `trimEnd`. `trim` works.

`linear` refuses the programs before (`js.number.from-value is unavailable`, no string `+`); it has no realm on this path.

## Implementation Plan

This is the row "`trimStart`" of slice 2 in #7914, and `trimEnd` with it. The plan there: trim and trimStart share one
builder.

- `string-whitespace.ts`: the second half of `trimStringBounds` becomes `skipTrailingWhitespace`, beside
  `skipLeadingWhitespace`. `trimStringBounds` is the two of them.
- `string-trim-body.ts`: `buildStringTrimDefinition` takes the function that moves the bounds.
- `native-source-objects.ts`: one row maker, `stringTrimRow`, for the three contracts, in the form of `stringAffixRow`.
- The contracts `js.object.string-trim-start` and `-end` beside `js.object.string-trim` (`contracts/manifest.ts`,
  `ordinary-object-callables.ts`), the names in `NATIVE_STRING_PROTOTYPE_ALGORITHMS`, a row each in `METHODS`
  (`string-method-algorithms.ts`).
- Not part of it: a call by the Annex B names `trimLeft` and `trimRight`. `String.prototype` holds both functions, but the
  name sets that find a method on a string value (`builtin-prototype-keys.ts`) know no aliases. They need one map from
  name to algorithm that each of those sets asks.

### Acceptance

- Both agree with node: each white space and line terminator, the empty string, a string that is only white space, ToString of
  the receiver, the TypeError for `undefined` and `null`.
- `trim`, `Number(s)` and `BigInt(s)`, which use the same scan, keep their bytes.
- Quality: one scan per end, one builder, one row maker.

## Result

Measured 2026-12-23 on this branch against main 4d55a254a3.

- Both methods agree with node for typed and untyped receivers, 16 white space and line terminator characters (and U+180E,
  U+200B, which are none), empty and all-white strings, ToString of the receiver and the two TypeErrors.
- A program with `trim` (49,248 bytes) and one with `Number(s)` (41,116 bytes) keep their bytes; `trimStart` in place
  of `trim` gives 49,204 bytes. `scripts/prepared-byte-identity.mts`, 805 programs: this change alters none.
- The two inventories of native methods (`tests/issue-3518-native-realm-requirements.test.ts`,
  `tests/issue-7350-b3b0-wrapper-catalog.test.ts`) list both.
- Mistakes put in on purpose (the two ends swapped, `trimStart` that trims both ends, no lower bound for the end) each
  fail a test.

Left open, the same before this change: `s.trimLeft()` and `s.trimRight()` (named abort, and a refusal on a string the checker
knows), see the plan.
