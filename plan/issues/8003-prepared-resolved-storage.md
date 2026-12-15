---
id: 8003
title: "Reuse resolved property storage for ordinary Prepared reads and writes"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7350, 7561, 7739, 8000, 8001]
assignee: "ttraenkler/codex"
---

# Reuse resolved storage across ordinary property operations

## Evidence

On 2026-12-15 the standalone Acorn 8.16.0 self-parse on main `d8b66499029c` plus #8000 and #8001 (O4 SHA-256 prefix `58cbd323adf6`) called the realm's own-property lookup 221,993 times. Of these, 115,462 came from prototype lookup and 97,967 from property assignment. Both callers already know the storage. The optimized Wasm still called the bag resolver 267,841 times inside own-property lookup. Each resolution called the closure matcher. A String wrapper anywhere in the program sent every resolved object through this path.

## Implementation Plan

1. In `src/runtime/wasmgc/values/builtin-function-property-bodies.ts`, reuse the object already proved by `buildBuiltinFunctionLookup` or returned by the bag resolver in `buildSourceObjectSetDefinition`. Keep the catalog path for identity-only storage and the exotic path for actual String wrappers. Retain the full lookup when the wrapper type is unknown. Share the storage operand contract with `source-object-bodies.ts`. Preserve lookup order and the actual receiver on accessors.
2. Exercise String indices, named aborts, ordinary data, closure properties and setters with the same dynamic read and write sites. Include a control that can detect loss of the ordinary dispatch. Verify the positive control against the previous source.
3. Rebuild the unmodified Acorn self-parse with required Prepared Standalone, validate the AST corpus, API, tokens and mutation controls, and compare scoped test262 verdicts and JS-host bytes. Count calls on diagnostic copies independently of timing.
4. Measure the warm parse against an identical control and a duplicate in paired rotated groups including direct Wasm and native V8. Record compilation, optimization, module load, initialization, harness, cold parse and size separately. Require no lost ordinary lookups and a measured reduction in redundant resolution.
