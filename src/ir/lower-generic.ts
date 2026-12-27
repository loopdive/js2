// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// IR → Wasm emission pass.
//
// This is where symbolic refs (IrFuncRef / IrGlobalRef / IrTypeRef) are
// resolved to concrete indices. Because lowering runs AFTER all imports are
// finalized by the caller, the legacy `shiftLateImportIndices` pass is a
// no-op for any function emitted via this path — that is the central payoff
// of the symbolic-ref design (spec #1131 §1.2).
//
// Emission strategy
// =================
//
// The emitter reconstructs structured Wasm control flow from the IR's basic
// blocks. Phase 1's control-flow shape is narrow: the entry block either
// ends in `return` (straight-line function) or in `br_if` to two
// tail-shaped arms that each terminate with `return` (or, recursively, with
// another nested if/else). No joins, no back-edges, no fall-through from
// structured blocks. This maps 1:1 onto Wasm's structured `if/else/end`
// without building a dominator tree.
//
// Per-block emission strategy, by the `Place` of each value (`analysis/value-places.ts`):
//   - Walk `block.instrs` in order. A value that is `stored` is emitted here,
//     followed by `local.set`; its uses are `local.get`. (Params are already
//     in locals, so they never need this.)
//   - All others are handled at the use site: one that is computed `atUse` via
//     inline tree emission, one that is `kept` via `tree + local.tee` on first
//     use and `local.get` after.
//   - Lower the terminator:
//       * `return` → emit each value, then a Wasm `return` op.
//       * `br_if`  → emit the condition, then a Wasm structured `if/else`
//                    containing the recursively-emitted then/else blocks.
//
// After the entry block emission, we append a `return` op (for a
// return-terminated function) or `unreachable` (for a br_if-terminated
// function). The latter satisfies Wasm's stack-type validator at function
// end — both arms of the structured if always `return`, so fallthrough is
// unreachable at runtime, but structurally we still need an op whose type
// is polymorphic.

// #1713: BackendEmitter trait seam. The layout-handle types this file
// historically declared now live in `backend/handles.js`.
import { createAbruptExitLowering, type ControlFrame } from "./lowering/abrupt-exits.js";
import type { BackendEmitter } from "./backend/emitter.js";
import type { IrLowerResolver, IrLoweredBody, IrLoweredSignature } from "./backend/lower-contracts.js";
import { emitStringOperation } from "./lowering/string-operations.js";
import {
  createStringBuilderLowering,
  tryEmitStringBuilderLength,
  tryEmitStringBuilderRead,
  tryEmitStringBuilderWrite,
} from "./lowering/string-builder.js";
import type { TypeConverter } from "./backend/contract.js";
import { type IrBackendKind, verifyIrBackendLegality } from "./backend/legality.js";
import type { IrVecLayout } from "./backend/handles.js";
import { type WasmInt32CoercionScratch } from "./backend/wasm-int32-coercion.js";
import { type WasmMathMinMaxScratch } from "./backend/wasm-math-minmax.js";
import { emittedCount, placeEmitted } from "./lowering/instruction-positions.js";
import {
  type AllocSiteId,
  type IrBlock,
  type IrFunction,
  type IrGlobalRef,
  type IrInstr,
  type IrSlotDef,
  type IrType,
  type IrValueId,
  asVal,
} from "./nodes.js";
import { IrInvariantError } from "./outcomes.js";
import { irRuntimeFuncRef } from "./callable-bindings.js";
import { Place } from "./analysis/value-places.js";
import { createIrDynamicScratchLocals } from "./lowering-dynamic-scratch.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import type { BlockType, LocalDef, ValType } from "./types.js";
import { type IrBodyLoweringContext } from "./lowering/body-context.js";
import { emitAsyncInstr } from "./lowering/async-instructions.js";
import { emitBinaryInstr } from "./lowering/binary-instructions.js";
import { emitBoxingInstr } from "./lowering/boxing-instructions.js";
import { emitCallInstr } from "./lowering/call-instructions.js";
import { emitClosureInstr } from "./lowering/closure-instructions.js";
import {
  emitIfInstr,
  emitIfStatementInstr,
  emitSwitchInstr,
  emitLoopInstr,
} from "./lowering/control-flow-instructions.js";
import { emitDynamicObjectInstr } from "./lowering/dynamic-object-instructions.js";
import { emitDynamicValueInstr } from "./lowering/dynamic-value-instructions.js";
import { emitExternInstr } from "./lowering/extern-instructions.js";
import { emitForOfVecInstr, emitForOfIterInstr, emitForOfStringInstr } from "./lowering/for-of-instructions.js";
import { emitGeneratorInstr } from "./lowering/generator-instructions.js";
import { emitIntrinsicInstr } from "./lowering/intrinsic-instructions.js";
import { emitObjectInstr } from "./lowering/object-instructions.js";
import { lowerIrTypeToValType } from "./lowering/value-types.js";
import { emitBufferInstr } from "./lowering/buffer-instructions.js";
import { emitMemoryInstr } from "./lowering/memory-instructions.js";
import { placeValues } from "./lowering/value-placement.js";
import { bareArrayLowering, emitVecInstr } from "./lowering/vec-instructions.js";
import { NONE } from "./packed/packed-function.js";

/**
 * Validate the one semantic-to-physical parameter exception currently owned by
 * the linked Parser route. The resolver is the source of the physical slot,
 * but the lowerer still has to reject a stale or foreign heap type before it
 * emits `ref.as_non_null` or publishes the function signature. Otherwise a
 * resolver bug can manufacture a Wasm body whose local and result carriers do
 * not agree even though both are reference-shaped.
 */
function requireExactPhysicalStringParameter(
  resolver: IrLowerResolver,
  backend: IrBackendKind,
  funcName: string,
  parameterIndex: number,
  logicalType: IrType,
  physical: { readonly type: ValType; readonly refineNonNull?: true },
): void {
  if (backend !== "wasmgc") {
    throw new IrInvariantError(
      "backend-legality-failure",
      "lower",
      `ir/lower: exact physical parameter refinement is only supported by WasmGC in ${funcName}`,
    );
  }
  const canonical = resolver.resolveString?.();
  const physicalType = physical.type;
  const physicalCarrierMatches =
    canonical?.kind === "ref" &&
    (physicalType.kind === "ref" || physicalType.kind === "ref_null") &&
    physicalType.typeIdx === canonical.typeIdx;
  const refinementMatches =
    physicalType.kind === "ref_null" ? physical.refineNonNull === true : physical.refineNonNull !== true;
  if (logicalType.kind !== "string" || !physicalCarrierMatches || !refinementMatches) {
    throw new IrInvariantError(
      "selection-preparation-mismatch",
      "lower",
      `ir/lower: exact physical parameter ${parameterIndex} in ${funcName} is not the canonical native-string carrier/refinement`,
    );
  }
}

export function projectIrFunctionSignatureWithConverter<S, Slot>(
  func: IrFunction,
  resolver: IrLowerResolver,
  emitter: BackendEmitter<S>,
  typeConverter: TypeConverter<Slot>,
): IrLoweredSignature<Slot> {
  const convertSlots = (type: IrType, where: string, parameterIndex?: number): readonly Slot[] => {
    const physical =
      parameterIndex === undefined ? undefined : resolver.resolveParamPhysicalType?.(func.unitId, parameterIndex, type);
    if (physical) {
      requireExactPhysicalStringParameter(resolver, emitter.backend, func.name, parameterIndex!, type, physical);
      return [physical.type as unknown as Slot];
    }
    const slots = typeConverter.convertType(type);
    if (slots.length === 0) {
      throw new Error(`ir/lower: ${emitter.backend} type converter produced no slots for ${where} in ${func.name}`);
    }
    return [...slots];
  };
  return {
    params: func.params.map((param, index) => ({
      name: param.name,
      slots: convertSlots(param.type, `param ${param.name}`, index),
    })),
    results: func.resultTypes.map((type, index) => convertSlots(type, `result ${index}`)),
  };
}

/** A type whose Wasm carrier only the resolver knows, so a null of it is lowered on that carrier. */
const hasResolvedCarrier = (type: IrType): boolean =>
  type.kind === "vec" ||
  type.kind === "string" ||
  type.kind === "dynamic" ||
  (type.kind === "val" && type.typeRef !== undefined);

/** The local of a slot. A reference slot names its type (`typeRef`), whose index is known only now. */
function slotTypes(
  { type: val, typeRef }: IrSlotDef,
  resolver: Parameters<typeof lowerIrTypeToValType>[1],
  fn: string,
) {
  const logicalType: IrType = { kind: "val", val, ...(typeRef && { typeRef }) };
  return { type: lowerIrTypeToValType(logicalType, resolver, fn), logicalType };
}

/**
 * #1584 (a0-tail): the real lowering, generic over the emitter sink `S`. With
 * `S = Instr[]` (WasmGC, the default) the emitted stream is byte-identical to
 * the pre-#1584 monolith. With `S = BytecodeSink` the SAME drive shape produces
 * a flat opcode stream — the bytecode arm is then produced by the REAL
 * `lower.ts`, not a hand-lowerer (the (a0) acceptance criterion).
 *
 * Op families that structurally embed nested `Instr[]` sub-buffers into a raw
 * WasmGC `Instr` (loop / try / await — see `requireInstrSink` below) are still
 * WasmGC-only: on a non-`Instr[]` sink they throw the not-yet-migrated boundary
 * loudly. Each migrates behind a typed trait primitive in §2a (a1..a6).
 */
export function lowerIrFunctionBody<S, Slot>(
  func: IrFunction,
  resolver: IrLowerResolver,
  // #1713: the active backend emitter and #3296 TypeConverter are separate
  // contract parts. Keeping both explicit prevents a non-Wasm caller from
  // inheriting the old WasmGC metadata default accidentally.
  emitter: BackendEmitter<S>,
  typeConverter: TypeConverter<Slot>,
): IrLoweredBody<S, Slot> {
  if (typeConverter.backend !== emitter.backend) {
    throw new Error(
      `ir/lower: backend contract mismatch for ${func.name}: emitter=${emitter.backend}, type-converter=${typeConverter.backend}`,
    );
  }
  const legalityErrors = verifyIrBackendLegality(func, emitter.backend, resolver);
  if (legalityErrors.length > 0) {
    const shown = legalityErrors.slice(0, 3).map((err) => err.message);
    throw new IrInvariantError(
      "backend-legality-failure",
      "backend-legality",
      `ir/lower: ${emitter.backend} backend legality failed for ${func.name}: ${shown.join("; ")}` +
        (legalityErrors.length > shown.length ? ` (+${legalityErrors.length - shown.length} more)` : ""),
    );
  }

  // #1584 (a0-tail): guard for op families that build nested instruction arrays and EMBED them into one
  // instruction (`{op:"loop", body: loopBody}`, `{op:"try", body: tryBody}`, the `await` `if` arms). A sink
  // that is no array, such as `BytecodeSink`, cannot hold them and is refused here. See plan/issues/1584 §2a.
  const requireInstrSink = (out: S): LoweredInstr[] => {
    if (!Array.isArray(out)) {
      throw new Error(
        `ir/lower: '${func.name}' uses an op family (loop/try/await) not yet migrated behind the trait — out of the bytecode subset. See plan/issues/1584 §2a.`,
      );
    }
    return out;
  };
  if (func.blocks.length === 0) {
    throw new Error(`ir/lower: function ${func.name} has no blocks`);
  }
  if (func.blocks[0].blockArgs.length !== 0) {
    throw new Error(`ir/lower: Phase 1 entry block must not declare block args (${func.name})`);
  }

  const places = placeValues(func);

  // --- index maps ---------------------------------------------------------

  const paramIdx = new Map<IrValueId, number>();
  const paramTypeOf = new Map<IrValueId, IrType>();
  func.params.forEach((p, idx) => {
    paramIdx.set(p.value, idx);
    paramTypeOf.set(p.value, p.type);
  });
  const { packed, place, definition, useCount } = places;
  const definitionOf = (v: IrValueId): IrInstr | undefined => {
    const row = definition[v] ?? NONE;
    return row === NONE ? undefined : packed.sources[row];
  };

  /**
   * IrType of an SSA value — looks up params first, then the defining instr's
   * resultType. Used by `box` / `unbox` / `tag.test` lowering to find the
   * union / boxed struct type for the operand.
   */
  const typeOf = (v: IrValueId): IrType => {
    const paramT = paramTypeOf.get(v);
    if (paramT) return paramT;
    const d = definitionOf(v);
    if (!d || !d.resultType) {
      throw new Error(`ir/lower: value ${v} has no known IrType in ${func.name}`);
    }
    return d.resultType;
  };

  // --- local allocation ---------------------------------------------------
  // In program order, every value that is not computed at its use gets one
  // internal emission slot, placed after the function's parameter slots.
  // Keep both its current Wasm-facing ValType and its logical IrType: the
  // former still drives the existing index-based emitters, while the latter
  // is what TypeConverter must see when assembling backend-neutral metadata.
  // Reconstructing an IrType from a ValType would erase facts such as unsigned
  // i32/i64, making a materialized Porffor local disagree with the same value
  // when carried as a parameter or result.
  type InternalLocalDef = LocalDef & { readonly logicalType: IrType };
  const locals: InternalLocalDef[] = [];
  const localIdx = new Int32Array(place.length);
  packed.forEachInstruction((row) => {
    const value = packed.result[row]!;
    if (value === NONE || place[value] === Place.atUse) return;
    const instr = packed.sources[row]!;
    if (!instr.resultType) {
      throw new Error(`ir/lower: local-bound SSA value ${value} has no resultType in ${func.name}`);
    }
    localIdx[value] = func.params.length + locals.length;
    locals.push({
      name: instr.kind === "loop.param" ? `$loop_${instr.name}` : `$ir${value}`,
      type: lowerIrTypeToValType(instr.resultType, resolver, func.name),
      logicalType: instr.resultType,
    });
  });

  // Slice 6 (#1169e): append slot locals AFTER all SSA-driven locals.
  // `slotWasmIdx(slotIndex)` returns the absolute Wasm local index for
  // a given slot.
  const slotBase = func.params.length + locals.length;
  const slotDefs = func.slots ?? [];
  for (const slot of slotDefs) {
    locals.push({ name: `$slot_${slot.name}`, ...slotTypes(slot, resolver, func.name) });
  }
  const slotWasmIdx = (slotIndex: number): number => slotBase + slotIndex;

  // Slice 11 (#1169n) — JS bitwise ops need TWO scratch f64 locals:
  //   - $js_bitwise_rhs: stash the right operand while we apply
  //     ToInt32 to the left.
  //   - $js_bitwise_tmp: scratch slot used INSIDE `emitJsToInt32` to
  //     duplicate the truncated value for modulo reduction.
  // Both are allocated lazily; one pair per function, reused across
  // every bitwise op in the body.
  //
  // #1126 Stage 3 — when one operand of a bitwise op is already
  // i32-typed in the IR, we need a SECOND rhs slot of i32 type for
  // those calls. This keeps the f64-rhs slot reusable for legacy paths
  // and avoids type-mismatched local stores. Both slots are allocated
  // lazily on first use of their type.
  let jsBitwiseRhsIdxF64: number | null = null;
  let jsBitwiseRhsIdxI32: number | null = null;
  let jsBitwiseTmpIdx: number | null = null;
  let mathMinMaxScratch: WasmMathMinMaxScratch | null = null;
  let dateSnapshotScratch: { timestamp: number; packed: number; year: number } | null = null;
  const ensureDateSnapshotScratch = (): { timestamp: number; packed: number; year: number } => {
    if (dateSnapshotScratch === null) {
      const alloc = (name: string): number => {
        const idx = func.params.length + locals.length;
        const type: ValType = { kind: "i64" };
        locals.push({ name, type, logicalType: { kind: "val", val: type } });
        return idx;
      };
      dateSnapshotScratch = {
        timestamp: alloc("$date_snapshot_timestamp"),
        packed: alloc("$date_snapshot_packed"),
        year: alloc("$date_snapshot_year"),
      };
    }
    return dateSnapshotScratch;
  };
  // #1373b C-1 — scratch externref local for the native-carrier `await`
  // unwrap (holds the operand across the ref.test/if discrimination, exactly
  // like `emitStandaloneAwaitUnwrap`'s temp local). Allocated lazily on the
  // first await in the function; reused across subsequent awaits.
  /** An externref scratch local, allocated on the first call and reused by the rest of the body. */
  const lazyExternrefScratch = (name: string): (() => number) => {
    let index: number | null = null;
    return () => {
      if (index === null) {
        index = func.params.length + locals.length;
        locals.push({ name, type: { kind: "externref" }, logicalType: { kind: "val", val: { kind: "externref" } } });
      }
      return index;
    };
  };
  const ensureAwaitScratchPromise = lazyExternrefScratch("$await_operand");
  const ensureRejectedScratchPromise = lazyExternrefScratch("$rejected_promise");
  // #1804 — scratch locals for `vec.new_fixed`: one per (array typeIdx) to stash
  // the `array.new_fixed` data ref while the length is pushed below it for the
  // (length, data) struct.new field order. Keyed by arrayTypeIdx so distinct
  // element types get distinctly-typed data locals; reused across literals.
  const vecNewFixedDataScratch = new Map<number, number>();
  const ensureVecDataScratch = (arrayTypeIdx: number): number => {
    const existing = vecNewFixedDataScratch.get(arrayTypeIdx);
    if (existing !== undefined) return existing;
    const idx = func.params.length + locals.length;
    const type: ValType = { kind: "ref_null", typeIdx: arrayTypeIdx };
    locals.push({ name: `$vec_data_${arrayTypeIdx}`, type, logicalType: { kind: "val", val: type } });
    vecNewFixedDataScratch.set(arrayTypeIdx, idx);
    return idx;
  };
  const vecElementScratch = new Map<string, number>();
  const ensureVecElementScratch = (type: ValType): number => {
    const key = `${type.kind}:${"typeIdx" in type ? type.typeIdx : ""}`;
    const existing = vecElementScratch.get(key);
    if (existing !== undefined) return existing;
    const idx = func.params.length + locals.length;
    locals.push({ name: `$vec_element_${key}`, type, logicalType: { kind: "val", val: type } });
    vecElementScratch.set(key, idx);
    return idx;
  };
  // #3733 — tmp-only accessor, split out of `ensureJsBitwiseScratch` so the
  // `x | 0` / `x ^ 0` zero-operand fast path below (which needs only the
  // ToInt32 scratch, not an rhs-holding slot) doesn't allocate an unused
  // rhs local on every call.
  const ensureJsBitwiseTmp = (): number => {
    if (jsBitwiseTmpIdx === null) {
      jsBitwiseTmpIdx = func.params.length + locals.length;
      const type: ValType = { kind: "f64" };
      locals.push({ name: "$js_bitwise_tmp", type, logicalType: { kind: "val", val: type } });
    }
    return jsBitwiseTmpIdx;
  };
  // (#3739) Lazily-allocated i64 scratch pool for `emitJsToInt32`'s fast
  // path (WasmGC/linear only — see that function). Kept
  // separate from `jsBitwiseTmpIdx` (f64) since the fast path doesn't use it.
  let jsBitwiseI64Scratch: WasmInt32CoercionScratch | null = null;
  const ensureJsBitwiseI64Scratch = (): WasmInt32CoercionScratch => {
    if (jsBitwiseI64Scratch === null) {
      const alloc = (name: string): number => {
        const idx = func.params.length + locals.length;
        const type: ValType = { kind: "i64" };
        locals.push({ name, type, logicalType: { kind: "val", val: type } });
        return idx;
      };
      jsBitwiseI64Scratch = {
        bits: alloc("$js_bitwise_i64_bits"),
        exponent: alloc("$js_bitwise_i64_e"),
        sign: alloc("$js_bitwise_i64_sign"),
      };
    }
    return jsBitwiseI64Scratch;
  };
  const ensureJsBitwiseRhsI32 = (): number => {
    if (jsBitwiseRhsIdxI32 === null) {
      jsBitwiseRhsIdxI32 = func.params.length + locals.length;
      const type: ValType = { kind: "i32" };
      locals.push({ name: "$js_bitwise_rhs_i32", type, logicalType: { kind: "val", val: type } });
    }
    return jsBitwiseRhsIdxI32;
  };
  const ensureJsBitwiseScratch = (rhsIsI32: boolean): { rhs: number; tmp: number } => {
    const tmp = ensureJsBitwiseTmp();
    if (rhsIsI32) {
      return { rhs: ensureJsBitwiseRhsI32(), tmp };
    }
    if (jsBitwiseRhsIdxF64 === null) {
      jsBitwiseRhsIdxF64 = func.params.length + locals.length;
      const type: ValType = { kind: "f64" };
      locals.push({ name: "$js_bitwise_rhs", type, logicalType: { kind: "val", val: type } });
    }
    return { rhs: jsBitwiseRhsIdxF64, tmp };
  };
  const ensureMathMinMaxScratch = (): WasmMathMinMaxScratch => {
    if (mathMinMaxScratch === null) {
      const alloc = (name: string): number => {
        const idx = func.params.length + locals.length;
        const type: ValType = { kind: "f64" };
        locals.push({ name, type, logicalType: { kind: "val", val: type } });
        return idx;
      };
      mathMinMaxScratch = {
        left: alloc("$math_minmax_left"),
        right: alloc("$math_minmax_right"),
      };
    }
    return mathMinMaxScratch;
  };
  const dynamicScratch = createIrDynamicScratchLocals(func.params.length, locals);

  // #1126 Stage 3 — best-effort `typeOf` that returns null instead of
  // throwing. Used by the fast-path operand inspection in `case "binary"`
  // to peek at IrTypes without breaking emit if some defensive contract
  // (no resultType, etc.) isn't met. The slow path still emits correct
  // code in that case.
  const tryTypeOf = (v: IrValueId): IrType | null => {
    try {
      return typeOf(v);
    } catch {
      return null;
    }
  };

  const resolveVecType = (type: IrType, alloc?: AllocSiteId): IrVecLayout | null => {
    if (type.kind === "vec") {
      const elementValType = lowerIrTypeToValType(type.elementType, resolver, func.name);
      if (type.layout) {
        return {
          valueType: {
            kind: type.nullable ? "ref_null" : "ref",
            typeIdx: resolver.resolveType(type.layout.carrierType),
          },
          vecStructTypeIdx: resolver.resolveType(type.layout.carrierType),
          lengthFieldIdx: type.layout.lengthFieldIndex,
          dataFieldIdx: type.layout.dataFieldIndex,
          arrayTypeIdx: resolver.resolveType(type.layout.dataType),
          elementValType,
        };
      }
      // Transitional IR fixtures may predate final Program-ABI preparation.
      // Production prepared components fail closed on the missing layout.
      return resolver.resolveVecForElement?.(elementValType, alloc) ?? null;
    }
    const valType = asVal(type);
    return valType ? (resolver.resolveVec?.(valType) ?? null) : bareArrayLowering(type, resolver, func.name);
  };

  // #3733 — best-effort constant-value peek, same defensive shape as
  // `tryTypeOf`. Used by the `js.bitor`/`js.bitxor` zero-operand fast path
  // below to recognise the `x | 0` / `x ^ 0` ToInt32-coercion idiom without
  // requiring the operand to already be i32-typed in IR (an untyped `number`
  // literal like the `0` in `s = (s + i) | 0` lowers as f64, so the existing
  // "both already i32" fast path above doesn't catch it).
  const tryConstOf = (v: IrValueId): number | null => {
    const d = definitionOf(v);
    if (!d || d.kind !== "const") return null;
    const c = d.value;
    return c.kind === "i32" || c.kind === "f64" ? c.value : null;
  };

  // --- emission -----------------------------------------------------------

  /** Whether the local of a value holds it on the path that is being written. */
  const isInLocal = new Uint8Array(place.length);

  // --- #2952 slice 2 — lowering-time label→depth resolver (Design A3) ------
  //
  // `br.label{label, mode}` stores NO depth: the Wasm `br` immediate is
  // derived HERE by counting structured frames between the branch site and
  // the frame that binds `label`. Every structured Wasm frame the emitter
  // opens (block / loop / if / try — each exactly ONE Wasm label) pushes one
  // `CtrlFrame` for the duration of its interior emission and pops on close,
  // so the stack mirrors the physical nesting at every emission point. This
  // is what makes the depth robust under buffer re-nesting: the IR carries
  // only the semantic label, and each emission point re-derives its own
  // relative depth.
  //
  // Frame kinds:
  //   - "break"    — the frame a `br.label{mode:"break"}` for this label
  //                  exits to (the loop's outer `block`).
  //   - "continue" — the frame whose br re-runs the loop's advance/cond
  //                  (the Wasm `loop` for pre-test while / forof.iter, or a
  //                  dedicated body-wrapping `block` for for / do-while /
  //                  counter-advancing for-of — emitted only when the body
  //                  actually contains a continue for this label, keeping
  //                  continue-free loops byte-identical).
  //   - "plain"    — any other frame (if / try / labeled-block later).
  //                  Try frames carry their active cleanup destination.
  //
  // #2952 slice 3 — `iterCloseSlot`: set on a `forof.iter` loop's OUTER
  // (break-target) frame. A `br.label` that CROSSES the frame (labeled
  // break/continue targeting an outer loop) must run that iterator's
  // `__iterator_return` before branching — IteratorClose on abrupt exit
  // (§14.7.5.7); the close call that physically follows the loop's block
  // is skipped by a crossing br. A br that TARGETS the frame (unlabeled /
  // labeled break of this very loop) lands AT that close call, so the
  // resolver emits nothing extra on a match — only on a cross.
  const ctrlStack: ControlFrame[] = [];
  const allocScratchLocal = (name: string, type: ValType): number => {
    const idx = func.params.length + locals.length;
    locals.push({
      name: `${name}_${idx}`,
      type,
      logicalType: { kind: "val", val: type },
    });
    return idx;
  };
  const stringBuilderCx = createStringBuilderLowering(slotDefs, emitter, slotWasmIdx, allocScratchLocal, {
    emitValue: (value, out) => emitValue(value, out),
    inlineDef: (value) => (place[value] === Place.atUse ? definitionOf(value) : undefined),
  });

  /**
   * Emit the rows of a block or a nested buffer in order: what runs where it stands. A value that is computed at its
   * use is left out; its use emits it.
   */
  const emitBufferAsStatements = (instrs: readonly IrInstr[], out: S): void => {
    for (const instr of instrs) {
      const value = instr.result;
      if (value === null) emitInstrTree(instr, out);
      else if (place[value] === Place.stored) {
        emitInstrTree(instr, out);
        storeValue(value, out);
      } else if (useCount[value] === 0 && places.isDropped(definition[value]!, value)) {
        emitInstrTree(instr, out);
        emitter.emitDrop(out);
      }
    }
  };

  /** Pop the value on the stack into its local. */
  const storeValue = (value: IrValueId, out: S): void => {
    emitter.emitLocalSet(localIdx[value]!, out);
    isInLocal[value] = 1;
  };

  const storeValues = (values: readonly IrValueId[], out: S): void => {
    for (let index = values.length - 1; index >= 0; index--) storeValue(values[index]!, out);
  };

  const { emitReturnExit, resolveBrLabel, emitTry } = createAbruptExitLowering(emitter, ctrlStack, {
    funcName: func.name,
    properTail: func.properTail,
    resultType: () => lowerIrTypeToValType(func.resultTypes[0]!, resolver, func.name),
    allocScratchLocal,
    emitBufferAsStatements,
    resolveIteratorReturn: () => resolver.resolveFunc(irRuntimeFuncRef("__iterator_return")),
  });

  /**
   * #1303 — Defensive coercion for bitwise op operands.
   *
   * Bitwise ops (`&`, `|`, `^`, `<<`, `>>`, `>>>`) require f64 on the
   * stack — their lowering chain `emitJsToInt32` starts with `f64.trunc`
   * which traps validation if the operand is not f64. The IR generator's
   * `requireF64` guard in `from-ast.ts` is supposed to prevent any
   * non-f64-val IR `binary` instruction from reaching the lowerer, but
   * on lodash `partial.js`'s `mergeData` the lowered operand still
   * arrives as externref. Suspected root cause (filed as #1305):
   * module-level `var WRAP_BIND_FLAG = 1` in JS mode is treated as
   * `any`; the IR generator types the use as f64-val based on the
   * literal initializer, but the lowered `global.get` returns externref.
   *
   * Defense: after `emitValue(v)` for a bitwise operand, check the IR
   * type. If it is NOT f64-val (the contract), emit `__unbox_number`
   * to coerce externref → f64. For correctly-typed values the branch
   * is never taken and codegen is byte-identical.
   *
   * Once #1305 lands the IR contract holds across the board and this
   * helper can be removed.
   */
  const coerceToF64ForBitwise = (v: IrValueId, out: S): void => {
    let t: IrType;
    try {
      t = typeOf(v);
    } catch {
      return; // value type unknown — leave as-is
    }
    if (t.kind === "val" && t.val.kind === "f64") return; // already f64
    // Try to resolve __unbox_number; if absent, leave the value alone
    // (the legacy validator will then surface the type mismatch and we
    // haven't masked any other contract violation).
    try {
      const idx = resolver.resolveFunc(irRuntimeFuncRef("__unbox_number"));
      emitter.pushRaw(out, { op: "call", funcIdx: idx });
    } catch {
      // resolver doesn't know __unbox_number — fall through unchanged
    }
  };

  const emitRuntimeCall = (name: string, argument: IrValueId, out: S): void => {
    const funcIdx = resolver.resolveFunc(irRuntimeFuncRef(name));
    emitValue(argument, out);
    emitter.pushRaw(out, { op: "call", funcIdx });
  };
  const emitValue = (v: IrValueId, out: S): void => {
    // #1584 (a0-tail): local.get/tee ARE trait primitives (Phase-1, realized by
    // both NeutralEmitter — byte-identical {op:"local.*"} — and BytecodeEmitter —
    // OP.LOAD/TEE). Route them through the typed methods, NOT pushRaw, so the
    // bytecode arm works and the WasmGC arm stays byte-identical.
    const pi = paramIdx.get(v);
    if (pi !== undefined) {
      emitter.emitLocalGet(pi, out);
      const physical = resolver.resolveParamPhysicalType?.(func.unitId, pi, paramTypeOf.get(v)!);
      if (physical) {
        requireExactPhysicalStringParameter(resolver, emitter.backend, func.name, pi, paramTypeOf.get(v)!, physical);
      }
      if (physical?.refineNonNull) {
        // pushraw-ok(#3521): exact prepared nullable native-string parameter refinement
        emitter.pushRaw(out, { op: "object.non_null" });
      }
      return;
    }
    if (isInLocal[v]) {
      emitter.emitLocalGet(localIdx[v]!, out);
      return;
    }
    const d = definitionOf(v);
    if (!d) throw new Error(`ir/lower: undefined SSA value ${v} in ${func.name}`);
    if (place[v] !== Place.atUse) {
      // The first use of a value that others use too: keep it for them.
      emitInstrTree(d, out);
      emitter.emitLocalTee(localIdx[v]!, out);
      isInLocal[v] = 1;
      return;
    }
    emitInstrTree(d, out);
  };

  /**
   * (#7252, #7106 lever S2) A module slot whose legacy ValType is narrower
   * than the IR value it holds, adapted by (slot ValType, IR type): a class
   * instance's `(ref null $C)` slot reads as the class's non-null ref, as
   * legacy reads it; a typed reference slot behind a dynamic value on an
   * externref carrier (#1914's match vector) reads through `extern.convert_any`
   * and is written back through `any.convert_extern` and `ref.cast null`.
   */
  const emitModuleSlotAdapter = (
    target: IrGlobalRef,
    value: IrType | null,
    direction: "read" | "write",
    out: S,
  ): void => {
    if (value?.kind === "class") {
      if (direction === "read") emitter.pushRaw(out, { op: "object.non_null" }); // pushraw-ok(#7252): `(ref null $C)` slot, as legacy reads it
      return;
    }
    if (value?.kind !== "dynamic" || resolver.resolveDynamic?.()?.kind !== "externref") return;
    const slot = resolver.resolveGlobalType?.(target);
    if (slot?.kind !== "ref_null") return;
    if (direction === "read") emitter.emitToExternref(out);
    else emitter.emitFromExternref({ kind: "val", val: slot }, out);
  };

  const emitInstrTree = (instr: IrInstr, out: S): void => {
    const from = emittedCount(out);
    emitInstrCode(instr, out);
    placeEmitted(out, from, instr.site);
  };

  const emitInstrCode = (instr: IrInstr, out: S): void => {
    switch (instr.kind) {
      case "const": {
        // (#5166) `const null` carries a SEMANTIC result type, but every
        // backend's `emitNull` answers on a ValType. After Program-ABI
        // preparation `attachIrVecLayouts` maps a physical vec ref BACK to a
        // logical `IrType.vec`, so the OOB arm of a nested-vec read
        // (`emitSafeVecGet`'s `ref_null` default for `m[5]` on a
        // `number[][]`) arrives here as `vec`, not `val`. Resolve it to the
        // physical carrier first. Without this the emitter throws "cannot
        // materialize null for IrType 'vec'" — a plain `Error`, so an untyped
        // INVARIANT and therefore a hard compile error, for a claim that is
        // otherwise fully lowerable.
        // (#7106) A `dynamic` null resolves the same way, to the lane's carrier.
        const nullCarrierType =
          instr.value.kind === "null" && instr.resultType && hasResolvedCarrier(instr.resultType)
            ? ({ kind: "val", val: lowerIrTypeToValType(instr.resultType, resolver, func.name) } as IrType)
            : null;
        emitter.emitConst(nullCarrierType ? { ...instr, resultType: nullCarrierType } : instr, func.name, out);
        return;
      }
      case "object.new":
      case "object.get":
      case "object.set":
      case "object.temporary":
      case "fnctor.new":
      case "fnctor.get":
      case "class.new":
      case "class.get":
      case "class.set":
      case "class.call":
      case "class.super_init":
      case "class.super_call":
      case "class.instanceof":
      case "class.static_call":
        emitObjectInstr(instr, bodyContext, out);
        return;
      case "call":
        emitCallInstr(instr, bodyContext, out);
        return;
      case "intrinsic":
        emitIntrinsicInstr(instr, bodyContext, out);
        return;
      case "global.get":
        emitter.emitGlobalGet(resolver.resolveGlobal(instr.target), out);
        emitModuleSlotAdapter(instr.target, instr.resultType, "read", out);
        return;
      case "global.set":
        emitValue(instr.value, out);
        emitModuleSlotAdapter(instr.target, typeOf(instr.value), "write", out);
        emitter.emitGlobalSet(resolver.resolveGlobal(instr.target), out);
        return;
      case "binary":
        emitBinaryInstr(instr, bodyContext, out);
        return;
      case "unary":
        emitValue(instr.rand, out);
        emitter.emitUnary(instr.op, out);
        return;
      case "select":
        // Wasm `select` pops [val1, val2, cond] and pushes val1 if cond != 0
        // else val2 — so `cond ? whenTrue : whenFalse` pushes whenTrue,
        // whenFalse, cond, then `select`.
        emitValue(instr.whenTrue, out);
        emitValue(instr.whenFalse, out);
        emitValue(instr.condition, out);
        emitter.emitSelect(out);
        return;
      case "if":
        emitIfInstr(instr, bodyContext, out);
        return;
      // The AST lowerer already coerced the operand to the function result.
      case "early.return":
        if (instr.value !== null) emitValue(instr.value, out);
        emitReturnExit(instr.value !== null, out);
        return;
      case "raw.wasm":
        for (const op of instr.ops) emitter.pushRaw(out, op);
        return;
      case "box":
      case "unbox":
      case "tag.test":
      case "coerce.to_externref":
      case "coerce.from_externref":
        emitBoxingInstr(instr, bodyContext, out);
        return;
      case "dyn.undefined":
      case "dyn.typeof":
      case "dyn.to_string":
      case "dyn.json_stringify":
      case "dyn.object_tag":
      case "dyn.string_carrier":
      case "dyn.truthy":
      case "dyn.to_number":
      case "dyn.eq":
        emitDynamicValueInstr(instr, bodyContext, out);
        return;
      case "dyn.own_property":
      case "dyn.arguments_length":
      case "dyn.current_this":
      case "dyn.global_object":
      case "dyn.instanceof_fn":
      case "dyn.instanceof":
      case "dyn.publish_argc":
      case "dyn.construct":
      case "dyn.member_get":
      case "dyn.member_set":
        emitDynamicObjectInstr(instr, bodyContext, out);
        return;
      case "string.len":
        if (stringBuilderCx && tryEmitStringBuilderLength(instr.value, stringBuilderCx, out)) return;
        emitStringOperation(instr, bodyContext, out);
        return;
      case "string.const":
      case "string.concat":
      case "string.repeat":
      case "string.eq":
      case "string.char_at":
      case "string.char_code_at":
        emitStringOperation(instr, bodyContext, out);
        return;
      case "closure.new":
      case "closure.cap":
      case "closure.call":
      case "refcell.new":
      case "refcell.get":
      case "refcell.set":
        emitClosureInstr(instr, bodyContext, out);
        return;
      case "slot.read":
        if (stringBuilderCx && tryEmitStringBuilderRead(instr.slotIndex, stringBuilderCx, out)) return;
        emitter.emitLocalGet(slotWasmIdx(instr.slotIndex), out);
        return;
      case "slot.write":
        if (stringBuilderCx && tryEmitStringBuilderWrite(instr.slotIndex, instr.value, stringBuilderCx, out)) return;
        emitValue(instr.value, out);
        emitter.emitLocalSet(slotWasmIdx(instr.slotIndex), out);
        return;
      case "vec.len":
      case "vec.get":
      case "vec.set":
      case "vec.set_length":
      case "vec.new_fixed":
        emitVecInstr(instr, bodyContext, out);
        return;
      case "buffer.value":
      case "buffer.get":
      case "buffer.set":
      case "buffer.matches":
        emitBufferInstr(instr, bodyContext, out);
        return;
      case "memory.load":
      case "memory.store":
      case "memory.bulk":
      case "memory.grow":
        emitMemoryInstr(instr, bodyContext, out);
        return;
      case "gen.push":
      case "gen.epilogue":
      case "gen.yieldStar":
      case "gen.setReturn":
        emitGeneratorInstr(instr, bodyContext, out);
        return;
      case "forof.vec":
        emitForOfVecInstr(instr, bodyContext, out);
        return;
      case "iter.new":
        emitRuntimeCall(instr.async ? "__async_iterator" : "__iterator", instr.iterable, out);
        return;
      case "iter.next":
      case "iter.done":
      case "iter.value":
        // #1620 v2: `__iterator_next` answers both at once, and only `forof.iter`, which takes both, is emitted.
        throw new Error(
          `IR lowering: '${instr.kind}' is no longer supported — __iterator_next ` +
            `returns multi-value (done, value); use forof.iter instead (#1620 v2)`,
        );
      case "iter.return":
        emitRuntimeCall("__iterator_return", instr.iter, out);
        return;
      case "forof.iter":
        emitForOfIterInstr(instr, bodyContext, out);
        return;
      // Slice 9 (#1169h) — exception handling.
      case "throw": {
        // Push the (already-coerced-to-externref) value, then `throw $exn`.
        // The from-ast layer guarantees `instr.value` has externref ValType.
        const tagIdx = resolver.ensureExnTag?.();
        if (tagIdx === undefined) {
          throw new Error(`ir/lower: resolver cannot resolve __exn tag for throw (${func.name})`);
        }
        emitValue(instr.value, out);
        // #1584 (a4): throw routes through the trait.
        emitter.emitThrow(tagIdx, out);
        return;
      }
      // #2952 slice 2 — unlabeled break/continue. Depth derived at emit time
      // by the ctrlStack resolver, including cleanup in crossed try regions.
      case "br.label": {
        resolveBrLabel(instr.label, instr.mode, out);
        return;
      }
      case "if.stmt":
        emitIfStatementInstr(instr, bodyContext, out);
        return;
      // #2952 slice 4 — break-only labeled frame (`lbl: { ... break lbl; }`).
      // One Wasm block; the frame binds the label for mode "break" only.
      case "labeled.block": {
        const bodySink: S = emitter.newSink();
        ctrlStack.push({ kind: "break", label: instr.label });
        emitBufferAsStatements(instr.body, bodySink);
        ctrlStack.pop();
        emitter.emitBlock({ kind: "empty" }, bodySink, out);
        return;
      }
      case "switch":
        emitSwitchInstr(instr, bodyContext, out);
        return;
      case "try": {
        const tagIdx = resolver.ensureExnTag?.();
        if (tagIdx === undefined) throw new Error(`ir/lower: resolver cannot resolve __exn tag for try (${func.name})`);
        requireInstrSink(out);
        emitTry(instr, tagIdx, slotWasmIdx, out);
        return;
      }
      case "forof.string":
        emitForOfStringInstr(instr, bodyContext, out);
        return;
      case "extern.new":
      case "extern.call":
      case "extern.prop":
      case "extern.propSet":
      case "extern.regex":
        emitExternInstr(instr, bodyContext, out);
        return;
      case "loop.param":
        // invariant (verifier): it stands in the `params` of its loop only, and the loop stores its value.
        throw new Error(`ir/lower: loop.param outside the parameters of a loop in ${func.name}`);
      case "while.loop":
      case "for.loop":
        emitLoopInstr(instr, bodyContext, out);
        return;
      case "async.return":
      case "async.throw":
      case "await":
        emitAsyncInstr(instr, bodyContext, out);
        return;
      case "gen.start":
      case "gen.yield":
        // invariant (producer-promise): the generator producer turns these into plan suspends (#7850).
        throw new Error(`ir/lower: ${instr.kind} in ${func.name} was not split into a generator plan`);
      // (#4070) Exhaustiveness gate — the highest-severity one in the IR.
      // This switch returns `void`, so nothing in the type system forced it to
      // be total: a new IR instruction kind without a case here used to fall
      // straight through and emit NO instructions, silently producing wrong
      // Wasm (a missing operand on the stack) rather than any error at all.
      // The `never` assignment turns that into a compile error at this line.
      default: {
        const _exhaustive: never = instr;
        void _exhaustive;
        // invariant (producer-promise): every IrInstr the selector claims must
        // have a lowering arm. Per #4035/#4502 a bare `Error` is the deliberate
        // hard-error classification — an un-lowerable kind is a broken promise
        // between the union and the emitter, not a capability gap to demote.
        throw new Error(
          `ir/lower: emitInstrTree has no case for IR instruction kind ${(instr as { readonly kind: string }).kind}`,
        );
      }
    }
  };

  const bodyContext: IrBodyLoweringContext<S> = {
    func,
    resolver,
    emitter,
    emitValue,
    coerceToF64ForBitwise,
    typeOf,
    tryTypeOf,
    tryConstOf,
    resolveVecType,
    slotWasmIdx,
    requireInstrSink,
    emitBufferAsStatements,
    storeValues,
    ctrlStack,
    dynamicScratch,
    ensureJsBitwiseTmp,
    ensureJsBitwiseScratch,
    ensureJsBitwiseRhsI32,
    ensureJsBitwiseI64Scratch,
    ensureMathMinMaxScratch,
    ensureDateSnapshotScratch,
    ensureVecDataScratch,
    ensureVecElementScratch,
    ensureAwaitScratchPromise,
    ensureRejectedScratchPromise,
  };

  const emitBlockBody = (block: IrBlock, out: S): void => {
    emitBufferAsStatements(block.instrs, out);
    const t = block.terminator;
    const from = emittedCount(out);
    switch (t.kind) {
      case "return":
        for (const v of t.values) emitValue(v, out);
        emitter.emitReturn(out, func.properTail);
        placeEmitted(out, from, t.site);
        return;
      case "br_if": {
        if (t.ifTrue.args.length !== 0 || t.ifFalse.args.length !== 0) {
          throw new Error(`ir/lower: Phase 1 br_if does not support branch args (${func.name})`);
        }
        const thenBlock = func.blocks[t.ifTrue.target as number];
        const elseBlock = func.blocks[t.ifFalse.target as number];
        if (!thenBlock || !elseBlock) {
          throw new Error(`ir/lower: br_if target missing in ${func.name}`);
        }
        emitValue(t.condition, out);
        // #1584 (a0-tail): each branch arm is built into its own sink and
        // handed to `emitIf` (which realizes the structured `if` per backend) —
        // the same drive shape the value-producing `if` instr uses.
        const thenOps: S = emitter.newSink();
        const elseOps: S = emitter.newSink();
        // #2856: the two arms are SEPARATE runtime paths, and the
        // structurizer tail-duplicates a shared successor block into each arm
        // (a converging mid-body `if` guard reaches its continuation from both
        // the then-block's `br` and this `br_if`'s false edge — see
        // `lowerStatementList`'s non-terminating-if rewrite in from-ast.ts).
        // `isInLocal` tracks "this value's local has been assigned on the
        // CURRENT path"; it is function-global. An intra-block multi-use value
        // defined in the duplicated successor is lazily tee'd on first use, so
        // the then-arm copy marks it materialized — then the else-arm copy sees
        // it as already-materialized and reads a local the else path never set
        // (a silent 0, or an "undefined SSA value" throw for a cross-block
        // def). Snapshot at the branch and restore before the else arm (and
        // after the `if`) so each path re-materializes its own locals. Values
        // materialized BEFORE the branch (on `out`) stay live in both arms.
        const inLocalBefore = isInLocal.slice();
        emitBlockBody(thenBlock, thenOps);
        isInLocal.set(inLocalBefore);
        emitBlockBody(elseBlock, elseOps);
        isInLocal.set(inLocalBefore);
        const blockType: BlockType = { kind: "empty" };
        emitter.emitIf(blockType, thenOps, elseOps, out);
        placeEmitted(out, from, t.site);
        return;
      }
      case "br": {
        // Unconditional branch — inline the successor block body. Same
        // pattern as the br_if arms above: emit the target block's instrs
        // + terminator directly, no structured `if` wrapper needed since
        // the branch is unconditional. This was added in #1167a so CF can
        // rewrite `br_if(const true, A, B)` to `br(A)` without crashing the
        // lowerer.
        if (t.branch.args.length !== 0) {
          throw new Error(`ir/lower: Phase 1-3 br does not support branch args (${func.name})`);
        }
        const target = func.blocks[t.branch.target as number];
        if (!target) {
          throw new Error(`ir/lower: br target missing in ${func.name}`);
        }
        emitBlockBody(target, out);
        return;
      }
      case "unreachable":
        emitter.emitUnreachable(out);
        placeEmitted(out, from, t.site);
        return;
    }
  };

  const body: S = emitter.newSink();
  emitBlockBody(func.blocks[0], body);
  // A br_if-terminated entry leaves fallthrough after the structured `if`.
  // Wasm's validator requires the function body to end with an op that
  // produces the return-type-shape on stack — `unreachable` is polymorphic
  // and satisfies that contract without emitting a real value.
  //
  // #1584 (a0-tail): this trailing-op fix-up inspects the last emitted `Instr`
  // (`.op === "return"`), which is a WasmGC-shaped peek. It applies only when
  // S = Instr[] (`Array.isArray`). On a non-`Instr[]` sink (bytecode), an
  // in-subset function's entry block ends in a `return` terminator, so no
  // trailing `unreachable` is needed; a function that didn't would surface the
  // missing terminal downstream, not here.
  if (Array.isArray(body)) {
    const wasmBody = body;
    const last = wasmBody[wasmBody.length - 1];
    if (!last || last.op !== "return") {
      emitter.emitUnreachable(body);
    }
  }

  const signature = projectIrFunctionSignatureWithConverter(func, resolver, emitter, typeConverter);

  return {
    name: func.name,
    body,
    params: signature.params,
    locals: locals.map((local) => ({
      name: local.name,
      slots: (() => {
        const slots = typeConverter.convertType(local.logicalType);
        if (slots.length === 0) {
          throw new Error(
            `ir/lower: ${emitter.backend} type converter produced no slots for local ${local.name} in ${func.name}`,
          );
        }
        return [...slots];
      })(),
    })),
    results: signature.results,
    exported: func.exported,
  };
}
