---
id: 10906
title: "The website names the wrong requirements for WasmGC and linear memory"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: website
goal: test262-conformance
sprint: current
related: [9212, 9261, 9904]
---

# What each backend needs to run

Project-lead request of 2027-01-01: the backend switch should name the WebAssembly version a backend needs, not
"browsers, Node.js". Linear memory said "any Wasm runtime", which is wrong as well.

## Measured

2027-01-01, main `913ed6c9`, command line output checked with wasm-opt 132, one feature switched off at a time:

| Program | WasmGC | Linear memory |
| --- | --- | --- |
| `a + b` on unknown values; `try`/`catch` with arrays | GC, exceptions, tail calls (3.0) | exceptions, tail calls (3.0), SIMD and bulk memory (2.0) |
| `console.log("hello")` | GC (3.0) | nothing beyond 1.0 |

So ordinary programs need WebAssembly 3.0 on both backends. Linear memory does without its garbage collection.

## Implementation Plan

- `website/components/t262-view-state.js`: WasmGC "any Wasm 3.0 runtime", linear memory "Wasm 3.0, no GC needed".
- `website/playground/backend-switch.ts` reads names and notes from that file instead of keeping a copy.
- `website/index.html`: the answer on JS hosts names WebAssembly 3.0, with runtimes as examples.
- `tests/issue-10906.test.ts` compiles a program for both backends and checks the features the notes claim.
