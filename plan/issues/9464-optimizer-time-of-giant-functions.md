---
id: 9464
title: "The optimizer takes minutes over one giant function"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: optimizer
goal: npm-library-support
related: [9027, 9439, 6985]
---

# #9464: the optimizer takes minutes over one giant function

## Problem

Node's `process` with `on` and `emit` on linear memory (`--ir --target linear`): js2 takes 85 s, `wasm-opt -O3` 302 s
(2026-12-25, 4 cores). Two runs of the passes after inlining take 137 and 129 s of it, one `coalesce-locals` 111 s. The
cause is one function of 325 KB that builds Node's library and runs once: at `-O3` Binaryen copies each small function
without calls to all its callers, also into this one, and each copy brings locals. `-O2`, which does not copy, takes 31 s.

## Implementation Plan

- `src/optimize.ts`: give Binaryen a lower limit for the size a caller may reach (`--inline-max-combined-binary-size`,
  200,000 bytes instead of 409,600), in `optimizerArgs`, which treats it like the limit it has already.
- `JS2WASM_INLINE_HINTS=imcbs=<n>` still sets another one.

Acceptance: the program above is optimized in a fraction of the time; Octane and Acorn do not change.

## Result

| `wasm-opt -O3` | limit 409,600 | limit 200,000 |
| --- | ---: | ---: |
| `process` on linear memory | 302 s, 4,964,546 bytes | 56 s, 4,878,033 bytes |

Same bytes with both limits: Acorn on WasmGC and on linear memory, and richards, crypto, deltablue, raytrace,
navier-stokes and splay of Octane (the programs of the speed guard, `benchmarks/speed-guard/programs.mjs`, optimized
with the arguments of `src/optimize.ts`). So their speed cannot change.

Test: `tests/issue-9027-build-preference.test.ts`.
