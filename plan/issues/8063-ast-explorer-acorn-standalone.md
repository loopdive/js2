---
id: 8063
title: "Playground AST explorer: rebuild the acorn artifact for target standalone"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: low
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: website
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8059]
---
# #8063 — AST explorer off the JS-host adapter

Found by #8059. `website/playground/ast-explorer.ts` loads the committed
`website/public/acorn/acorn.wasm` (built by `scripts/build-acorn-wasm.mjs` on
the gc target) through `buildCompiledAdapterImports`, `instantiateWasm` and
`wrapExports` — the JS-host value bridge. `tests/playground-acorn-artifact.test.ts`
checks that path. Once the gc target is removed, the artifact must be rebuilt
on standalone with an AST readout that does not need the value bridge.

## Implementation Plan

To be written by the owner: measure whether acorn compiles and parses on
standalone (the dogfood acorn standalone lane exists), define how the AST
crosses the boundary (e.g. a JSON string export), rebuild the artifact and
switch the explorer and its test.
