---
id: 9431
title: "Compiled modules use try_table, which Node 22.12 and 24.0 reject without a flag, while package.json allows Node >= 20"
status: ready
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: runtime, tooling
language_feature: n/a
goal: dogfood
related: [5229, 6440]
---

# #9431 — the declared Node floor does not load the compiled module

## Problem

`package.json` declares `"engines": { "node": ">=20" }`. Every standalone module the compiler emits on main contains
`try_table` (opcode `0x1f`, the exnref form of exception handling): even `print(1 + 1)` does, through runtime helpers
such as `fitsLine`. Measured 2026-12-25 on main `2ccbcec4f1`, Prepared path, standalone, by compiling two small
programs and calling `new WebAssembly.Module(bytes)` in each Node (installed with `npm i --no-save node@<v>`):

| Node | `try_table` validates | WasmGC validates | the compiled module |
|---|---|---|---|
| 20.20.2 | no | no | fails |
| 22.0.0 | no | yes | fails |
| 22.12.0 | no | yes | `Compiling function #55:"fitsLine" failed: Invalid opcode 0x1f (enable with --experimental-wasm-exnref)` |
| 24.0.0 | no | yes | the same error |
| 22.12.0 / 24.0.0 with `--experimental-wasm-exnref` | yes | yes | not tried |
| 22.23.5 (this box's `/opt/node22`), 24.24.0, 25.9.0 | yes | yes | compiles |

So the floor is metadata only: Node 20 has no WasmGC by default, and early Node 22 and 24 lack exnref. #5229 asks for a
package-level proof at the floor; this issue is the concrete gap it would find.

## Implementation Plan

To be written by the owner. One of:

- raise `engines.node` to the first versions whose V8 ships exnref by default (find the exact 22.x and 24.x lines;
  22.23.5 and 24.24.0 work, 22.12.0 and 24.0.0 do not), and say so in `docs/getting-started.md`; or
- keep the floor and document the flag, with a smoke test under the floor (#5229).

Acceptance: the declared floor loads a compiled `print(1 + 1)` without flags, checked by a test or CI job that runs that
Node.
