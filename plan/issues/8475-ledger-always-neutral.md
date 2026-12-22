---
id: 8475
title: "The ledger of a Prepared program keeps neutral operations only"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir, backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8446]
related: [8417]
origin: "Review of #8446"
---

# #8475 — The ledger of a Prepared program keeps neutral operations only

## Problem

`PhysicalModuleReservations(module, objects = "gc")` can resolve every body as it is filled. Since #8446 the compiler
always passes `"neutral"`; only tests still build a ledger in GC form (103 test files construct one). So the mode, its
flag `#keepsNeutral` and the conversion in `storedBody` (18 calls) are kept for tests alone.

## Implementation Plan

- `src/wasm/physical/module-reservations.ts`: drop the parameter, the flag and `storedBody`; a fill stores what it gets.
  Its callers in `src/backend/wasmgc/resources/` compare with the body itself.
- Tests that emit a ledger go through `gcModule` (`tests/helpers/gc-module.ts`), as those of an emission do since #8446.
- Land it when the stack on PR 8393 has landed: it touches the same resource files.

### Acceptance

- WasmGC byte-identical on the 805 proving programs and Acorn; the same test rows pass.
- Code quality: `neutralToGc` has one caller behind the ledger, `gcProgram`.
