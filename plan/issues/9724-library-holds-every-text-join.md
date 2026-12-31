---
id: 9724
title: "A compiled library holds the helper for every number of texts that a program joins"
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
related: [8635, 8710, 9390, 9594]
---

# 177 files of `intl402` do not compile on the stored library

## Problem

Full run 51910872957 (2026-12-26, main ad4eeb672d): 194 of 3,357 files of `intl402` fail, 177 of them with
`physical module reservations: image lacks native-string-values:v1:output:batch:<n>`.

`a + b + c` calls a helper for that number of texts (three to eight). A program emitted on a compiled library can only use the
helpers that the library holds, and the library held those that its own code uses. `testIntl.js` of the harness joins a number of
texts that the code of Temporal and Intl happens not to join any more.

## Implementation Plan

- `calculate` in `src/ir/program/native-string-output-requirements.ts`: a program that holds the whole runtime (`wholeRuntime`)
  selects every arity of `STRING_CONCAT_MANY_NATIVE_ARITY`, as the vector and boundary helpers do already, and the binary one
  also where its own code joins nothing.
- Test: the library of `tests/issue-8635-program-on-compiled-library.test.ts` joins at most five texts; programs on it join three
  to eight.

Quality: one condition at the place that selects the helpers, and one list of the arities in the runtime's contract, which the
declarations of the helpers now read too. Programs that are no library keep their bytes.

## Result

Measured on 2026-12-26 on 830afd8b66 with this change, on the stored library like the queue (`TEST262_REALM_LIBRARY=compiled`):

- Of the 132 other files with `testIntl.js` that the cause can reach, 62 files spread over `intl402` and `Locale.prototype.minimize`
  (195 files) 194 pass. The first 445 files of `intl402` in the order of the list were measured before: 436 pass, none fails with
  the old cause.
- The whole of `intl402` was not run here (it takes hours on four cores). The merge queue's full run counts it.
- What stays open has other causes: `Intl` of a second realm (11 files), `BigInt.prototype.toLocaleString` as an own property (2),
  large integral numbers as BigInt (4), the likely subtags of rare languages (1).

