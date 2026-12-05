---
id: 7820
title: "One held-row text set for the realm literal plan and the public builtin declaration"
status: in-progress
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 3518
related: [7813, 7354]
---

# The public builtin declaration requires literals the realm does not seed

## Problem

`tests/issue-3518-builtin-request-literal-authentication.test.ts` and
`tests/issue-3518-native-object-realm-declarations.test.ts` are red on main (5d30ff277): 33 rows stop at
`native strings: missing literal "toLocaleString"`.

`planNativeRealmLiterals` seeds the texts of the held realm rows but skips a property whose intrinsic value the
realm does not hold (#7354 A1, `Array.prototype.map`). `declareNativePublicBuiltinFunctionRequests` built the same
text set inline without that filter, so it required a key the plan never reserved. Two copies of one rule drifted.

## Implementation Plan

- `src/ir/program/native-realm-requirements.ts`: `heldCatalogRowTexts(rows)`, next to `heldCatalogRows`, the one
  definition of the texts held rows seed, with the unheld-member filter.
- `src/backend/wasmgc/program/native-realm-literals.ts` and
  `src/backend/wasmgc/resources/native-builtin-function-requests.ts`: both read it; their inline copies go.
- No new module; the success path seeds the same literal set, so prepared bytes and the gc byte-diff are identical.
- Lead decision (2026-12-05): the test-only public declaration API stays; deleting it would be a separate follow-up.

Acceptance: both files pass; one text definition; prepared bytes and gc byte-diff identical.

## Masked layers (bisected 2026-12-05)

With the dedupe the literal failure is gone; what it masked, each first-parent bisected on main:

| Layer | First bad | Class | Change |
|---|---|---|---|
| 40 held callables, not 44 (80 requests, 40 entries/types, 82 functions, 42 globals, no `%Object%` Construct) | #7615 (#7574, Object as a realm value) | stale | `%Object%` and `Object.prototype.{toLocaleString,toString,valueOf}` are `heldWith: "%Object%"`; the fixture program does not use Object as a value |
| 11 rows: "mutable capture has no issued ref-cell type owner" | #7519 (#7354 L0c) | stale helper | a binding a nested function shares lives in a ref cell; `publicRealmClosures` reserves the cells as `program-consumer.ts` does |
| `%Function.prototype%` identity row | #7504 | stale | the issuer declares the held projection, a filtered copy for a row with an unheld member: compare with `toEqual` |
| bootstrap filling audit | 9cbe3ad6a | stale | each type token is checked with `assertPhysicalIndexToken` |

Open: `tests/issue-3518-native-mixed-object-access.test.ts` (13 rows red on main at the same literal) has 4 rows left at
"noncanonical executable dependency mixed:keys:find-own"; not yet bisected.
