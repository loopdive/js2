---
id: 7820
title: "One definition for drifted realm-literal and object-key copies behind the 3518 realm tests"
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
  definition of the literal texts of the held rows (a superset of what the kernel seeds; reserving an unread text is
  harmless, a missing one fails the fill). One predicate, `holdsValue(ids)`, filters unheld members in both.
- `src/backend/wasmgc/program/native-realm-literals.ts` and
  `src/backend/wasmgc/resources/native-builtin-function-requests.ts`: both read it; their inline copies go.
- `src/backend/wasmgc/resources/native-object-access.ts`: `ordinaryObjectKeyDefinitions(dependencies, pack)` builds the
  hash, key-equality and find-own bodies; the lookup fill and the mixed object access auditor
  (`native-mixed-object-access.ts`) both call it. The auditor's copy had drifted: 2910a443b added
  `slotHintStringTypeIdx` to the producer only, so every genuine fill was "noncanonical executable dependency
  mixed:keys:find-own".
- No new module. The success path seeds the same literal set and fills the same bodies, and the auditor has no
  production caller, so prepared bytes and the gc byte-diff are identical.
- Lead decision (2026-12-05): the test-only public declaration API stays; deleting it would be a separate follow-up.

Acceptance: one definition each for the held-row texts and the ordinary key bodies; the brl and realm-declarations
files pass; prepared bytes and gc byte-diff identical.

## Masked layers (bisected 2026-12-05)

With the dedupe the literal failure is gone; what it masked, each first-parent bisected on main:

| Layer | First bad | Class | Change |
|---|---|---|---|
| 40 held callables, not 44 (80 requests, 40 entries/types, 82 functions, 42 globals, no `%Object%` Construct) | #7615 (#7574, Object as a realm value) | stale | `%Object%` and `Object.prototype.{toLocaleString,toString,valueOf}` are `heldWith: "%Object%"`; the fixture program does not use Object as a value |
| 11 rows: "mutable capture has no issued ref-cell type owner" | #7519 (#7354 L0c) | stale helper | a binding a nested function shares lives in a ref cell; `publicRealmClosures` reserves the cells as `program-consumer.ts` does |
| `%Function.prototype%` identity row | #7504 | stale | the issuer declares the held projection, a filtered copy for a row with an unheld member: compare with `toEqual` |
| bootstrap filling audit | 9cbe3ad6a | stale | each type token is checked with `assertPhysicalIndexToken` |

`tests/issue-3518-native-mixed-object-access.test.ts` (13 rows red on main at the same literal): with the shared key
definitions the structural owner rows pass; its post-fill mutation row is stale since #7378 (the owner's structural
re-check rejects first, the seal again). Its two coordinate suites stop in `beforeAll` at "string.const runtime is
unavailable": the fixture fills source bodies without a string runtime, the limit #7463 names (lead decision pending).

## Open questions

- Performance, for the L0c owner (lead, 2026-12-05): since #7519, `STATE_SOURCE`'s read-only captured parameter `seed`
  lives in a ref cell (two `refcell` allocations in `makeCaptured`): every binding a nested function shares gets an
  activation cell. Not changed here.
