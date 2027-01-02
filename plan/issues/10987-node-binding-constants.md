---
id: 10987
title: "Match Node v24.24.0's Linux x64 constants binding"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10983, 9701]
---

# Node's constants binding

## Implementation Plan

- On a901f79e36f2 the official `test-binding-constants.js` reached the
  assertions and found no trace or internal group. Compare all names,
  values, order, prototypes and property attributes with the official
  Linux x64 Node v24.24.0 binary, including the zlib object.
- Update `scripts/node-lib/runtime/bindings/constants.js` and the zlib
  table it uses. Keep a single source for the zlib constants. Preserve
  writable group references and extensibility while protecting scalar
  properties. Regenerate the shipped library from the pinned checkout.
- Check every group on the generated path and the public modules that
  share them. Run the unmodified binding and public constants tests on
  WasmGC, with zlib and os controls, and compare them to native Node.

## Result

The shipped runtime has all six constant groups and one zlib table.
Scalar constants are read-only and non-configurable. The containers
have no prototype and remain extensible. The OpenSSL and zlib version
numbers and the Brotli dictionary error match the pinned version.

A separate program inspected the same binding on Node v24.24.0
(Linux x64, official bookworm-slim image) and WasmGC. All 462 rows
matched, including 440 leaf values, ten group references, eleven
prototype and extensibility checks and one identity check for the
objects shared with os and zlib.

All seven selected original files passed on WasmGC and native Node.
The previously failing binding-constants passed, as did constants,
fs-constants, os-constants-signals, zlib-crc32, async-wrap-destroyid
and uv-binding-constant. Both binding regressions and 25 project
tests for zlib, timers and os passed, including the WASI comparisons.
The pinned library rebuild check and both project and targeted type
checks passed. This run does not establish a full-suite rate.
