---
id: 10527
title: "Let simple JS host operations run without the Wasm realm"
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
related: [10468, 10466, 10358]
---

## Implementation Plan

Use explicit JS embedding on the two IR backends and in the browser playground.
Prove direct calls from whole scripts, preserving the general compiler for dynamic programs.
Keep number expressions in the IR, text and DOM handles on the JS boundary, and errors
from direct calls in the host. Preserve the mount and portable builds.
Measure editor and optimized Wasm sizes and execute both targets.

## Result

The initial experiment declared a new ordinary object intrinsic. That still selected the
realm, even after the host call became a single import. The final implementation keeps
pure numeric expressions in the IR as private functions. The module completion hook
links their results to typed synchronous JS imports. No object intrinsic is needed.
Mounted DOM operations use the existing page grants and carry views as externref.
The host throws directly only for code with no handler. Other programs keep their
normal exception ABI. The public API requires jsHost, enabled for single scripts
in the playground. Native and WASI keep their existing code.

Measured with Node 25.9.0 from 9e868973cd55e3. The editor uses deferred startup and
static linking. The optimized build uses level 3. Sizes in Wasm bytes.

| Program | Backend | Editor before | Editor after | Optimized before | Optimized after |
| --- | --- | ---: | ---: | ---: | ---: |
| Numeric log | WasmGC | 32569 | 198 | 745 | 75 |
| Numeric log | Linear | 35261 | 198 | 289 | 69 |
| Body text | WasmGC | 114034 | 190 | 99497 | 106 |
| Body text | Linear | 162201 | 190 | 139095 | 106 |

The numeric case is `function add(a,b) { return a+b; } console.log(add(3,4));`.
The DOM case is `document.body.textContent = "Hallo";`. Neither editor module
contains a native-realm function. Tests instantiate both targets, check mount
isolation, order and thrown errors, and exercise reassignment and catch blocks.
