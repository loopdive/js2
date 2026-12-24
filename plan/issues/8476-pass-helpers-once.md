---
id: 8476
title: "Helpers that several program passes repeat exist once"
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

# #8476 — Helpers that several program passes repeat exist once

## Problem

In `src/backend/wasmgc/program/`:

- `field(typeIdx, fieldIdx)`, a `record.get`, is written five times: `bound-groups.ts`, `compact-record-storage.ts`
  (exported), `cursor-method-tags.ts`, `literal-field-tests.ts`, `receiver-layout-bodies.ts`.
- The type of the function that rewrites nested bodies (`Children` or `RewriteChildren`) is written seven times:
  `compact-record-reads.ts`, `compact-record-sites.ts`, `compact-records.ts`, `inline-own-data-read.ts`,
  `module-field-reads.ts`, `receiver-layout.ts`, `receiver-writes.ts`.

## Implementation Plan

- `field` moves next to `localGet` in `src/runtime/wasmgc/values/emit-idioms.ts`; the five copies go.
- The type moves next to `rewriteChildren`, whose signature it is; the passes import it.
- Land it when the stack on PR 8393 has landed: it touches the same files.

### Acceptance

- WasmGC byte-identical on the 805 proving programs and Acorn.
- Code quality: one definition each, no pass declares its own.
