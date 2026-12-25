---
id: 9256
title: "Prepared path: variables that an entry module forwards are not exported from the Wasm module"
status: ready
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: modules
goal: ir-full-coverage
related: [7829, 8569, 9243]
---

# #9256 - Export the variables an entry module forwards

## Problem

Seen in the review of #9243, 2026-12-25. The entry
`export { s, n } from "./leaf.mjs"; export var own = "q";` with the leaf `export var s = "a"; export var n = 1;` compiles
without a diagnostic, but the Wasm module exports only `own`. A host that reads `s` or `n` gets `undefined`. `export *`,
and an import that is exported again, do the same. A forwarded number was always left out; since #9243 every other
value is too, where it was a compile error before.

## Implementation Plan

The entry's own variables become exports through `exportCarrierProjection` (#7829), which joins exports to the
declarations of the entry alone. Join each exported name to the home that `ModuleExports.resolve` finds, so that a
forwarded variable gets the global of the module that declares it.

Acceptance: the three spellings export live globals with the same values Node's namespace object has.
