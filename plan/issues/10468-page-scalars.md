---
id: 10468
title: "Omit the callback entry and object conversion for literal page requests"
status: done
completed: 2026-12-29
sprint: current
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [10466, 10220, 9168]
---

## Implementation Plan

A page that only sends literal text can still contain the exported callback dispatcher,
the table of callback identities and conversion of arbitrary objects into wire records.
Measure the editor and optimized builds on both backends from 25f70e645257f0.

- Prove in the frontend that a single script consists entirely of named document access,
  writes and calls with primitive literals. Keep the general page library for any
  nonliteral argument, callback, computed name, alias, implicit promise or other source.
- In the generated page library specialize only the outgoing values and the callback entry.
  Retain ordinary request framing, reply decoding, host checks, exception transport and
  order. Keep using the existing page capability in the playground.
- Check scoped writes and denied operations, the observed sequence of host requests,
  both targets and the continued presence and behavior of callbacks in general programs.

## Result

A single script with only named document access and primitive literal arguments
no longer exports the callback dispatcher or links the callback map and general
record encoder. The page still decodes replies and errors from the host.
The direct DOM path and the mount's access checks stay unchanged.

Compiled `document.body.textContent = "Hallo";` with Node 25.9.0 from 25f70e645257f0.
The editor uses deferred initialization and static library linking. The optimized
build uses level 3. All sizes below are Wasm bytes before compression.

| Target | Editor before | Editor after | Optimized before | Optimized after |
| ------ | ------------: | -----------: | ---------------: | --------------: |
| WasmGC | 237931 | 143036 | 199693 | 118481 |
| Linear | 328935 | 203632 | 266638 | 169559 |

The editor keeps 438 of 591 functions on WasmGC and 554 of 748 on linear memory.
The built-in initializer takes 5355 and 11025 bytes respectively.
A separate build with #10466 applied as well measures 113932 and 162074 bytes
in the editor and 99424 and 138967 after optimization.

The regression tests cover both backends, request order, denied selectors, event
dispatch, and conservative fallback for aliases, modules, objects, computed
names, optional chains, promises and page handles.
