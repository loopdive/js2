---
id: 10781
title: "Linear memory: paths of a function share what is known of its variables"
status: done
completed: 2026-12-31
priority: medium
feasibility: easy
task_type: performance
area: codegen
goal: platform
created: 2026-12-31
related: [10767, 8445]
---

# #10781 — One map of facts for paths that know the same

## Problem

`LocalFacts` (#8445) keeps what is known of each variable while a function is lowered. Each branch, label and `if` copied
the whole map, and a join made every entry anew. In a function with thousands of variables and labels, that is most of the
time in the linear backend: 2.7 of 3.4 s for a program with a class, `URL` or `async` on a compiled library whose finished
functions are not lowered again (the trial of #10767, 2026-12-31).

## Implementation Plan

- `LocalFacts` keeps its state in a `ForkingMap` (#9288), as its counterpart for WasmGC does (`reference-proofs.ts`): a
  fork costs the same whatever the map holds, and a join looks only at what the paths changed since they parted.
- `forking-map.ts` moves from `src/backend/wasmgc/program/` to `src/wasm/model/`, where both backends can use it.

Acceptance: the modules stay byte-identical, the trial's 2.7 s go, no other program takes longer.

## Result

- The backend takes 0.6 instead of 3.4 s for these programs (trial of #10767).
- On main 2026-12-31, two compiles at a time: Acorn as a quick build for linear memory 25.1 instead of 30.8 s, as a command
  34.7 instead of 35.7 s, one run each.
- Byte-identical: 12 modules of four programs (for commands, for linear memory, as a quick build), and Acorn's two.
