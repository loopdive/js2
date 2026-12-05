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

## Investigation (in progress)

With the dedupe, a second layer that the literal failure masked shows:

1. The public realm holds 40 callables, not 44: `%Object%` and `Object.prototype.{toLocaleString,toString,valueOf}`
   are no longer held callables (bisect running).
2. 11 realm-declarations rows fail in `publicRealmClosures` (tests/helpers/native-object-realm.ts):
   "mutable capture has no issued ref-cell type owner".
3. The bootstrap audit row is stale since 9cbe3ad6a (filling audits each type token with
   `assertPhysicalIndexToken` instead of `physicalIndices`).
