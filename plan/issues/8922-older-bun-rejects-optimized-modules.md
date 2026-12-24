---
id: 8922
title: "Bun 1.4.5 rejects most optimized WasmGC modules: `any.convert_extern` on `noextern`"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: low
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: emit
language_feature: n/a
goal: platform
related: [1842, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8922 — Bun 1.4.5 rejects most optimized WasmGC modules: `any.convert_extern` on `noextern`

## Problem

Bun 1.4.5 refuses 19 of 26 WasmGC modules of the ordinary pipeline built with `-O3`:

```
any.convert_extern reference to type (ref null noextern) expected Externref
```

The modules are valid: `noextern` is a subtype of `extern`, and V8 and Wasmtime
accept them. A module of one function (`ref.null noextern; any.convert_extern;
drop`) shows it. The unoptimized module of the one program tried loads, so wasm-opt
narrows the null. Bun 1.5.0 accepts all of them. Bun uses the engine of Safari, so
Safari versions of the same age may refuse them too; that is not tested.

Measured 2026-12-24 at `93444e9a1`.

## Implementation Plan

1. Test the one-function module in current and previous Safari.
2. If a supported Safari refuses it, replace `any.convert_extern` of a null by
   `ref.null none` after wasm-opt, in the existing post-optimization step.
   Otherwise close this and keep the note in `docs/running-outside-node.md`.
