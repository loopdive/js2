// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * The state of one function body's lowering that the instruction-family
 * modules in this directory read. `lowerIrFunctionBody` builds it once per
 * body, after its analysis passes (use counts, slot layout, scratch locals),
 * and hands the same object to every family.
 */

import type { BackendEmitter } from "../backend/emitter.js";
import type { IrVecLayout } from "../backend/handles.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import type { WasmInt32CoercionScratch } from "../backend/wasm-int32-coercion.js";
import type { WasmMathMinMaxScratch } from "../backend/wasm-math-minmax.js";
import type { IrDynamicScratchLocals } from "../lowering-dynamic-scratch.js";
import type { AllocSiteId, IrFuncRef, IrFunction, IrInstr, IrType, IrValueId } from "../nodes.js";
import type { ValType } from "../types.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { ControlFrame } from "./abrupt-exits.js";

export interface IrBodyLoweringContext<S> {
  readonly func: IrFunction;
  readonly resolver: IrLowerResolver;
  readonly emitter: BackendEmitter<S>;

  // --- values ---------------------------------------------------------------
  /**
   * Push `value` on the stack. A parameter or an already stored value is a local read; anything else emits its
   * instruction tree here, and a value with several uses is also stored on this first one.
   */
  readonly emitValue: (value: IrValueId, out: S) => void;
  /** After `emitValue` of a bitwise operand: unbox it to f64 where its recorded type is not f64 (#1305). */
  readonly coerceToF64ForBitwise: (value: IrValueId, out: S) => void;
  readonly typeOf: (value: IrValueId) => IrType;
  /** `typeOf` for fast-path inspection: null where the type is not recorded, instead of throwing. */
  readonly tryTypeOf: (value: IrValueId) => IrType | null;
  /** The instruction that defines `value`, where that is one of this body. */
  readonly definitionOf: (value: IrValueId) => IrInstr | undefined;
  readonly resolveVecType: (type: IrType, alloc?: AllocSiteId) => IrVecLayout | null;
  /** Wasm local index of a function slot. */
  readonly slotWasmIdx: (slotIndex: number) => number;
  /** Narrow the sink to raw Wasm instructions; throws on a backend whose sink is not `Instr[]`. */
  readonly requireInstrSink: (out: S) => LoweredInstr[];

  // --- nested regions -------------------------------------------------------
  /** Emit a nested buffer as statements, storing the values that later code reads from a local. */
  readonly emitBufferAsStatements: (body: readonly IrInstr[], target: S) => void;
  /** Pop the values on the stack, the last of `values` on top, into the locals of `values`. */
  readonly storeValues: (values: readonly IrValueId[], out: S) => void;
  /** Enclosing structured-control frames, innermost last; arms push and pop around their bodies. */
  readonly ctrlStack: ControlFrame[];

  // --- scratch locals, allocated on first use and shared by the body --------
  readonly dynamicScratch: IrDynamicScratchLocals;
  readonly ensureJsBitwiseTmp: () => number;
  readonly ensureJsBitwiseScratch: (rhsIsI32: boolean) => { rhs: number; tmp: number };
  readonly ensureJsBitwiseRhsI32: () => number;
  readonly ensureJsBitwiseI64Scratch: () => WasmInt32CoercionScratch;
  readonly ensureMathMinMaxScratch: () => WasmMathMinMaxScratch;
  readonly ensureDateSnapshotScratch: () => { timestamp: number; packed: number; year: number };
  readonly ensureVecDataScratch: (arrayTypeIdx: number) => number;
  readonly ensureVecElementScratch: (type: ValType) => number;
  readonly ensureAwaitScratchPromise: () => number;
  readonly ensureRejectedScratchPromise: () => number;
}

/**
 * (#4070) Makes a family's instruction switch total at compile time. An arm that is missing would emit nothing and
 * leave an operand off the stack, which is wrong Wasm without any error.
 */
export function unhandledInstruction(instr: never, family: string): never {
  // invariant (producer-promise): the dispatch in `lowerIrFunctionBody` sends a kind here only when this family owns it.
  throw new Error(
    `ir/lower: ${family} has no case for IR instruction kind ${(instr as { readonly kind: string }).kind}`,
  );
}

/**
 * (#3526) The one authority for an instruction's prepared runtime callable. Preparation attaches `provider` to every
 * instruction that needs one before lowering runs, so a missing one is a preparation defect, not a lowering case:
 * fail closed instead of choosing a symbol here.
 */
export function requirePreparedProvider(provider: IrFuncRef | undefined, kind: string, funcName: string): IrFuncRef {
  if (!provider) {
    throw new Error(`ir/lower: ${kind} has no prepared runtime provider (${funcName})`);
  }
  return provider;
}
