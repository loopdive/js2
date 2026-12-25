---
id: 9240
title: "Prepared path: Reflect.defineProperty on a module namespace, and modules that export an index"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: conformance
area: ir
language_feature: module-namespace
es_edition: ES2020
goal: ir-full-coverage
sprint: current
related: [8162, 9082]
---

# #9240 — Reflect.defineProperty on a module namespace, and modules that export an index

## Problem

- `Reflect.defineProperty(ns, "name", { value: other })` threw a TypeError. §10.4.6.6 answers `false`: an export is
  described as writable, yet a define may not change its value. `allowsChange` (#9082) saw a writable property and let
  the realm's define run, which throws.
- `import * as ns` of a module with the exports `"0"` and `"1"` was refused, because an ordinary object lists its
  indices first, and a namespace lists all names in code unit order (#8162). Here both orders are the same.

## Implementation Plan

- `js.object.is-export` (`module-namespace-bodies.ts`, beside `bind-export`) tells an exported binding by the entry's
  mark. `allowsChange` takes it as an optional question and treats such a property as one that is not writable, with the
  test it has for those. Only a program that holds a namespace object (`ProgramObjects.moduleNamespaces`) asks.
- `prepared-import-refusals.ts` compares the two orders instead of looking for an index.

Acceptance criteria: the files below pass; programs without a namespace object keep their bytes; no second set of rules
for a define.

## Result

The three files pass (IR path, standalone, 2026-12-25): `dynamic-import/namespace/await-ns-define-own-property.js`,
`promise-then-ns-define-own-property.js` and `module-code/export-expname-binding-index.js`. 43 other files of
`Reflect.defineProperty`, `Proxy` and namespaces answer as in CI's run of main `3c14229844`, and the 805 programs of
`scripts/prepared-byte-identity.mts` keep their bytes.
