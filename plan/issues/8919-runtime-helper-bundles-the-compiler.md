---
id: 8919
title: "The JavaScript helper for compiled modules pulls the whole compiler into the bundle and does not start in a Worker"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: n/a
goal: platform
related: [3103, 6794, 7419, 8915]
origin: "Project lead, 2026-12-24: try compiled programs on Wasmtime and edge platforms and write down what works and what is missing (#8915)"
---

# #8919 — The JavaScript helper for compiled modules pulls the whole compiler into the bundle and does not start in a Worker

## Problem

`<name>.imports.js` imports `wrapExports` and the instantiate helpers from the
runtime. `src/runtime.ts` line 17 imports `compileSource` from `./compiler.js`
for one function (`compileAndInstantiate`), so a bundler takes the compiler, TypeScript and
`node:module`, `node:fs` and `node:child_process` with it.

Measured 2026-12-24 at `93444e9a1` with esbuild, minified:

| Bundle | Size | In workerd 2026-12-17 |
| --- | --- | --- |
| worker with the runtime | 11.0 MB | does not start: `__filename is not defined` |
| the same with `compiler.js` replaced by a stub | 102 kB (27 kB gzip) | starts |
| worker with `@loopdive/js2@0.71.0/runtime` | 11.6 MB, only with Node built-ins allowed | not run |

The helper has two more problems on Workers: `instantiateBytes` compiles at run
time, which Workers forbid (`Wasm code generation disallowed by embedder`), and
text parameters do not cross the boundary (#7419).

## Implementation Plan

1. Move `compileAndInstantiate` to its own module, exported from the package
   root next to `compile`. `runtime.ts` then has no path to `compiler.ts`.
2. Let the generated helper take a `WebAssembly.Module` too.
3. A test bundles `src/runtime.ts` and fails when an input is `src/compiler.ts`,
   `typescript` or a `node:` module.

Acceptance: the bundle test; a worker using the generated helper answers a
request in workerd; no second copy of the helper.
