---
id: 8405
title: "The IR lowering writes neutral object operations: one emitter for WasmGC and linear memory"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir, backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8381]
related: [1713, 1714, 2953, 2956, 7354]
origin: "Step 3 of #8379"
---

# #8405 — The IR lowering writes neutral object operations

## Problem

The Prepared path has two emitters behind one interface: `WasmGcEmitter` writes GC instructions, `LinearEmitter` writes
addresses of an older array layout. #8381 lowers neutral bodies to linear memory, so a second emitter has nothing left
to decide on this path. It only keeps a second layout alive.

## Measured (2026-12-22, branch of #8381)

- 78 GC instructions are written in the IR lowering: `lower-generic.ts`, `lowering/` and `wasmgc-emitter.ts`
  (count of quoted `struct.`, `array.`, `ref.`, `any.`, `extern.` and `call_ref` names).
- Array and object literals, and closures, use the realm on standalone (25–52 KB modules). On linear they are refused in
  the front end (`resolver cannot register vec for array literal`, `ordinary read .x of a receiver off its source
  carrier`). This issue does not change that; steps 4 to 6 of #8379 do.

## Implementation Plan

### Target structure

- `WasmGcEmitter` becomes the one emitter of the Prepared path. Its record, sequence, null, cast and conversion methods
  write the neutral operation. The file and class get a name without a backend. The backend kind, which the legality
  check asks for, becomes a constructor argument.
- `fillPreparedPrimaryUnit` (`program-native-invocation.ts`) no longer chooses an emitter. The ledger resolves the body
  for WasmGC and keeps it for linear.
- The ordinary pipeline (`lowerIrFunctionToWasm`, `src/legacy/ir-bridge/integration.ts`) resolves the finished body once
  with `neutralToGc`.
- The GC instructions that `lower-generic.ts` and `lowering/abrupt-exits.ts` push past the emitter are written as neutral
  operations, or go through the emitter method that already exists for them (Promise state and value).
- `LinearEmitter` stays for the old linear pipeline (`linear-integration.ts`) only. It goes when that pipeline does.

### Not in this issue

`call_ref`, `ref.func` and exceptions have no neutral operation yet (step 6 of #8379). They stay as they are, and the
neutral ledger refuses them by name.

### Acceptance

- WasmGC output is byte-identical: `scripts/prepared-byte-identity.mts`, `scripts/prove-emit-identity.mjs check`.
- The tests of #8381 pass with the shared emitter; the linear modules of its programs keep their bytes.
- The Prepared path does not import `LinearEmitter`.
- Code quality: no method of the emitter branches on the backend, and no body is resolved twice.
