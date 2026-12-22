---
id: 8405
title: "The IR lowering writes neutral object operations: one emitter for WasmGC and linear memory"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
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
# 2026-12-22: two import lines. The old linear pipeline resolves the neutral body it is given.
loc-budget-allow:
  - src/legacy/ir-bridge/linear-integration.ts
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

- `WasmGcEmitter` becomes `NeutralEmitter` (`src/ir/backend/neutral-emitter.ts`), the one emitter of the Prepared path.
  Each of its methods writes neutral operations. The backend kind, which the legality check asks for, is a constructor
  argument.
- The operation set is complete for what the lowering writes. New: `sequence.new`, `sequence.fill`, a cast that lets null
  through, `value.null`, `integer.box`/`unbox`, `function.null`/`value`/`call`, and `try_table`. Each gives WasmGC exactly
  one instruction (`neutral-to-gc.ts`).
- `LoweredInstr` is what the lowering writes: neutral operations, and backend instructions where the runtime still hands
  out GC code. Emitters, resolvers and the ledger take it. The ledger resolves a body for WasmGC and refuses a backend
  instruction in a neutral program, as before.
- `fillPreparedPrimaryUnit` (`program-native-invocation.ts`) no longer chooses an emitter. The ordinary pipeline
  (`lowerIrFunctionToWasm`, `linear-integration.ts`) resolves the finished body once with `neutralToGc`.
- `LinearEmitter` stays for the old linear pipeline only. It goes when that pipeline does.
- Linear memory: a function value is a slot of the module's one table (`function-table.ts`). The slots are sorted by type,
  so a type test is an interval test, as for records. A call through a value is `call_indirect`.
- Two declarations of one structure are one type on both backends. The rule moves from `backend/wasmgc/program` to
  `wasm/physical/canonical-types.ts` and both use it. The old path forwards to it: the boundary gate keeps the entries of
  an active layer.

### Acceptance

- WasmGC output is byte-identical: `scripts/prepared-byte-identity.mts`, `scripts/prove-emit-identity.mjs check`.
- The programs of #8381 run on both backends with the shared emitter; each new operation answers and traps alike on both.
- The Prepared path does not import `LinearEmitter`.
- Code quality: no method of the emitter branches on the backend, and no body is resolved twice.

## Result (2026-12-22)

- One emitter for both backends. No method of it branches on the backend.
- WasmGC output is byte-identical to main `b96f08b9a0`: 805 Prepared programs, 45 direct emits, 40 string rows.
- `tests/issue-8405-neutral-operations.test.ts` runs each new operation on both backends, with traps and exceptions.

### Review

An adversarial review with fresh context asked for changes. It ran hand-written programs on both backends.

| Finding | Answer |
| --- | --- |
| A record with the structure of a string got the string's layout | Fixed: a role makes a type different from one without it |
| Null trapped before a later operand could throw | Fixed: the operation itself traps, as on WasmGC |
| A caught value reached a label of another carrier | Refused by name; no code can run on that way |
| An object operation only in a global's initializer was not lowered | Fixed |
| Subtypes of function types were claimed but wrong | Refused by name; the ledger does not reserve any |
| `sequence.new`, `integer.box` and `value.from_object` in an initializer | Refused by name today; they come with the realm, which is the first to need them |
| A pinned text of `issue-7354-str-emitter-requests` | Updated |
| Unused `LinearEmitter` import, and string literals resolved twice | Removed |
| `ref.null.extern` as the default of a global | Now `value.null` |
| GC instructions in the async arms of `lower-generic.ts` | Rewritten with the promise bodies they call, in #8417 |
| `pushRaw` too narrow in two experimental emitters, stale comments and test titles | Fixed |
| `bumpBranches` shifts catch targets twice | A bug on main that changes WasmGC output: its own issue |
| Scripts that name `wasmgc-emitter.ts` | Kept: they compare pinned commits that have the file |
