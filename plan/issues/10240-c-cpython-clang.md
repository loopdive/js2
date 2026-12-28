---
id: 10240
title: "Compile CPython C helpers with js2 and Clang for Wasm and native targets"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend
language_feature: c
goal: ir-full-coverage
related: [9535, 9882, 9950]
---

## Problem

The original normal inverse CDF helper in CPython 3.13.18 uses four
forward jumps to the same error path. js2 refuses the first. Its C
command also has no way to build the same input with Clang as a control.

## Implementation Plan

- Represent jumps out to forward function-level labels as exits from
  structured blocks. Retain ordinary scope, loop and switch rules.
  Refuse backward jumps, entry into a nested scope, unresolved or
  repeated labels and jumps across function-level declarations.
- Give the C command an explicit Clang choice for Wasm via WASI SDK
  and for direct native output. Keep js2 the default. Run both Wasm
  paths under the existing WASI runner.
- Compare value and error results for the original isclose and normal
  inverse CDF helpers across both tools and both targets. Include
  tests of nested jumps, fallthrough and unsupported control flow.

## Result

At 874874d4608326, js2 passed the four isclose probes and refused
the inverse CDF helper at the first jump. Both original function bodies
now compile with either compiler. The test substitutes a flag for
`PyErr_SetString` and an unused pointer for the module argument.
It exercises isolated helpers. Entire extension modules need the Python C API.

- The new `tests/dogfood/c-cpython-kernels.mjs` check passed all 10
  input and error cases on each of js2 Wasm, js2 native, Clang Wasm
  (WASI SDK 29) and Clang native (Apple Clang 21 on arm64).
- All 41 tests in `tests/issue-9535-c-frontend.test.ts` and
  `tests/issue-9632-c-vector-math.test.ts` passed with
  `WASI_SDK_PATH` set. The six existing C fixtures compile to identical
  Wasm before and after the change.
- The explicit `--compiler clang` option builds a native executable
  from source or a WASI command with the SDK's math library.
  Unsupported jumps in js2 still give a source diagnostic.
