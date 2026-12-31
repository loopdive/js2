// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// ---------------------------------------------------------------------------
// The backend contract — v1 FREEZE (#3029-S1 / #3029-S4).
//
// Normative companion: docs/architecture/target-architecture.md ("The backend
// contract") and src/ir/backend/README.md (ownership + operand-order rules).
//
// A backend — WasmGC, linear, or a future MLIR/Cranelift lowering —
// is these declared parts, all consulted through the interfaces in
// this file, none through imports of another backend's internals:
//
//   1. TypeConverter        IR type        → backend value slots
//   2. BackendEmitter<Sink> IR instruction → terminal backend ops on a sink
//   3. LayoutResolver       IR shape       → memoized layout handles
//
// WHAT "FREEZE" MEANS (and does not mean)
// ---------------------------------------
// This file freezes the SHAPE of the seam, not its completeness:
//   - Methods may be ADDED to any of the interfaces (additive change,
//     as #2953/#2956 discover needs). Removing or re-typing a frozen member
//     is a breaking change and needs an issue + migration wave.
//   - What the freeze forbids is new BYPASSES around the seam: new backend
//     work must be expressible as an implementation of (a subset of) these
//     interfaces, never as another hand-rolled path.
//   - The freeze is call-site-neutral: nothing in this file changes any
//     existing behavior. Where a live interface already realizes a contract
//     part (`BackendEmitter`, `IrLowerResolver`), the contract re-exports it
//     as the canonical name rather than duplicating it (duplication would
//     drift; see the per-part notes below).
// ---------------------------------------------------------------------------

import type { IrType } from "../nodes.js";
import type { ValType } from "../types.js";
import { type IrBackendKind } from "./legality.js";

// ---------------------------------------------------------------------------
// Part 2 — BackendEmitter<Sink> (already live; re-exported as contract surface)
// ---------------------------------------------------------------------------
// The instruction-level half of a backend: typed emission *intents*
// (`emitVecGet`, `emitBox`, `emitClosureNew`, …) pushing terminal ops onto an
// opaque `Sink`. The sink is the ONE representation-specific seam (#1715):
// WasmGC/linear use `Instr[]`, an MLIR backend
// would use a builder. Operand evaluation order is the CALLER's job (lower.ts
// emits operand subtrees before calling a primitive); the emitter never calls
// back into value emission. `pushRaw` is the audited escape hatch, ratcheted
// down by #2953 (R-ESCAPE).
export type { BackendEmitter } from "./emitter.js";

// The backend identity enum shared by legality, emitters, and assemblers.
export type { IrBackendKind, IrBackendLegalityError } from "./legality.js";

// ---------------------------------------------------------------------------
// Part 3 — LayoutResolver (live as `IrLowerResolver`; canonical contract name)
// ---------------------------------------------------------------------------
// The layout-handle factory: resolves IR shapes (vec / object / closure /
// refcell / union / boxed / class / string / dynamic) to memoized layout
// handles (`IrVecLowering`, `IrObjectStructLowering`, … — see handles.ts) and
// owns the string/boxing emission helpers. MEMOIZATION LIVES HERE and only
// here: one WasmGC struct per shape per module, shared with the legacy path
// via the registries in integration.ts.
//
// The interface is frozen under its contract name here; `IrLowerResolver` is
// the same type (the today-name). #3029-S3 extracts the *implementation* out
// of integration.ts so `src/ir/` stops importing `src/codegen/`; the shape a
// backend implements is already exactly this. Layout handles are per-backend
// data and are NEVER serialized (#3030 D4).
export type { IrLowerResolver, IrLowerResolver as LayoutResolver } from "./lower-contracts.js";
export type {
  IrBoxedLowering,
  IrClassLowering,
  IrClosureLowering,
  IrObjectStructLowering,
  IrRefCellLowering,
  IrUnionLowering,
  IrVecLayout,
  IrVecLowering,
} from "./handles.js";

// ---------------------------------------------------------------------------
// Part 1 — TypeConverter (declared here; #1851 L3 promotes the free function)
// ---------------------------------------------------------------------------

/**
 * Backend value-slot conversion: how one IR type is carried as backend
 * value(s).
 *
 * - WasmGC: `Slot = ValType`, and every IR type converts to EXACTLY ONE slot
 *   (the current realization is the free function `lowerIrTypeToValType` in
 *   lower.ts, which delegates the symbolic kinds — string/object/closure/
 *   class/union/boxed/dynamic — to the LayoutResolver and wraps the result).
 * - Linear: scalar IR types are one slot; the DYNAMIC residue is a
 *   value+tag slot PAIR (`[f64 value, i32 tag]` — the ratified #1852 §1
 *   representation), which is why the contract returns `readonly Slot[]`
 *   and not a single slot.
 *
 * The converter is TOTAL over the IR types its `BackendLegality` admits: if
 * legality accepts a function, `convertType` must not throw on any type in
 * it. Conversely it MAY throw (loudly, with the type kind in the message) on
 * types legality rejects — callers are expected to have gated already.
 *
 * Purity: `convertType` may register backend types as a side effect (the GC
 * realization lazily registers structs via the LayoutResolver), but must be
 * idempotent — converting the same IrType twice yields identical slots and
 * at most one registration (memoization is the LayoutResolver's job).
 */
export interface TypeConverter<Slot = ValType> {
  readonly backend: IrBackendKind;
  /** IR type → the backend value slot(s) that carry one value of it. */
  convertType(t: IrType): readonly Slot[];
}
