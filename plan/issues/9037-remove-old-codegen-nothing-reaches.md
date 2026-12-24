---
id: 9037
title: "Remove declarations of the old codegen that nothing uses"
status: done
completed: 2026-12-24
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: refactor
area: codegen
language_feature: compiler-internals
goal: ir-full-coverage
parent: 8896
related: [3090, 7143]
assignee: "ttraenkler/claude-legacy-removal"
origin: "Project lead, 2026-12-24: plan the legacy removal and execute it"
---

# #9037: Remove declarations of the old codegen that nothing uses

## Problem

`src/codegen`, `src/codegen-linear` and `src/legacy` hold 148 declarations (3,118 lines, measured 2026-12-24) that no
entry point of the compiler reaches. `check:dead-exports` keeps most of them, because a test names them.

## Implementation Plan

Remove the ones that nothing names at all, in `src`, `tests`, `scripts`, `benchmarks`, `examples` or the playground: types
and aliases without a reader, two test seams no test uses, and a wrapper of the type evidence with its overload.
`src/codegen/host-carrier-to-primitive.ts` had one type left and goes as a file, with its row in
`scripts/compiler-boundaries.json`. Imports that only they used go too.

What stays, and why:

| Kept | Why |
|---|---|
| the reference counting under `src/codegen-linear/refcount` (about 1,900 lines) and `src/codegen-linear/simd.ts` (834) | only their tests and a benchmark use them, but other threads work on linear memory and may want them; asked on the coordination pull request |
| the TypeScript RegExp engine in `src/codegen/regex` | tests use it as the reference for the Wasm one |
| what a test names | needs `scripts/dead-export-baseline.json`, which is decision D3 of #7143 |
| `UNION_TAG_NULL` | it records which tag is taken |

**Acceptance:** typecheck and the gates pass; the emitted Wasm cannot change, since no code that runs was touched.
