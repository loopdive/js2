---
id: 7654
title: "Fold the 11 `\"async.native.number-to-string\"` feature literals into one formatter predicate"
status: backlog
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
goal: backend-agnostic-ir
depends_on: []
related: [7350]
---

# #7654 — one predicate for the native number formatter's feature

## Problem

The Prepared path's native number formatter is identified by the feature string `"async.native.number-to-string"`
(the "async" is historical, see `src/ir/program/number-to-string-target.ts`). The literal is spelled out in 11 places,
each answering the same question: is this the formatter? The places are the manifest feature list, the callable
declaration, the provider row, the support preparation, the demand scan, the requirements derivation and the provider
census. A rename, or a second formatter entry, has to touch all 11 consistently, and nothing checks that they agree.

Found while planning #7350 B3e. PRV-B3e finding 6 ruled the fold out of that slice.

## The 11 sites (main `330caff2a8`, `grep -rn '"async.native.number-to-string"' src`)

| # | file:line | use |
| --- | --- | --- |
| 1 | `src/frontend/builtins/prepare-number-format.ts:26` | `manifest.requestFeature(…)` |
| 2 | `src/frontend/builtins/prepare-number-format.ts:28` | `manifest.resolveProvider(…)` |
| 3 | `src/ir/runtime/native-async-callables.ts:46` | the callable declaration row |
| 4 | `src/ir/runtime/native-async-callables.ts:82` | the provider row |
| 5 | `src/ir/runtime/contracts/manifest.ts:400` | the feature list |
| 6 | `src/ir/program/formatter-support.ts:70` | `find((row) => row.feature === …)` (the adapter) |
| 7 | `src/ir/program/runtime-support.ts:299` | the demand scan's feature test |
| 8 | `src/ir/program/native-number-format-requirements.ts:153` | the call collection's feature test |
| 9 | `src/ir/program/native-number-format-requirements.ts:179` | `nativeAsyncCallablePolicyMismatch(…)` |
| 10 | `src/ir/program/native-number-format-requirements.ts:181` | `providers.filter((provider) => provider.feature === …)` |
| 11 | `src/compiler/prepared-formatter-census.ts:39` | the census's adapter lookup |

## Direction

- One exported constant for the feature, with sites 3–5 as its definition.
- One predicate (`isNumberFormatterCall`, or #7350 B3e's `numberFormatDemand` if that lands first) and one adapter
  lookup, for sites 6–8 and 11.
- Sites 1, 2, 9 and 10 take the constant.

The change is pure, so emitted bytes stay identical: `scripts/prepared-byte-identity.mts` 804 / 804, and the
ordinary pipeline unchanged.

## Acceptance criteria

- `grep -rn '"async.native.number-to-string"' src` finds exactly one definition.
- Byte identity as above. `check:dead-exports`, the loc and func budgets pass.
