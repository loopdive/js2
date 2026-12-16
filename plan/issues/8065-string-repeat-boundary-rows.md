---
id: 8065
title: "Compiler-boundary rows for the #8055 String.prototype.repeat modules"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ci
sprint: current
goal: ir-full-coverage
---

# Boundary rows for `String.prototype.repeat`

## Problem (measured)

On main 61a975ed (2026-12-16), `node scripts/check-compiler-boundaries.mjs --mode inventory --base HEAD~1` exits 1:
#8055 added `src/ir/program/dynamic-string-repeat.ts` and `src/runtime/wasmgc/values/string-repeat-body.ts` without
rows in `scripts/compiler-boundaries.json` (`unclassified-module`, `unclassified-target`, `unclean-active-layer`, and
the `forbidden-transitive-path` errors that follow from them).

## Implementation Plan

- `scripts/compiler-boundaries.json` only, rows shaped like the siblings:
  - `string-repeat-body.ts`: `native-runtime` layer entry and a `clean` module row next to
    `string-last-index-of-body.ts`;
  - `dynamic-string-repeat.ts`: a `clean` `ir-program` row next to `string-method-algorithms.ts` (its importer).
- No source change. The `%String.prototype.repeat%` row missing from
  `tests/issue-3518-native-realm-requirements.test.ts` is fixed in PR #8145, not here.
- Acceptance: the inventory check exits 0 against `HEAD~1` and `origin/main`.

## Result

Inventory check exits 0 (`errors: []`) on the branch.

## Follow-up (2026-12-16)

PR #8145 (Proxy) had appended the same two rows while #8065 was in the queue, so
main `0af7bfaa` carried each path twice and the inventory check failed with
`duplicate-classification`. The later copy (after `dynamic-reflect.ts`) is removed;
the rows next to their siblings stay. Inventory check exits 0 against `origin/main`.
