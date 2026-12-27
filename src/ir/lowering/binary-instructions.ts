// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `binary`: arithmetic, comparison and the JS bitwise operators, whose f64 operands pass through ToInt32 first.
 */
import type { BackendEmitter } from "../backend/emitter.js";
import { emitWasmInt32Coercion, type WasmInt32CoercionScratch } from "../backend/wasm-int32-coercion.js";
import { NUMBER_OPERATORS, type WordOperation } from "../core/number-operators.js";
import { type IrInstr, type IrType, type IrValueId, asVal } from "../nodes.js";
import type { LoweredInstr } from "../../wasm/model/neutral-instructions.js";
import type { IrBodyLoweringContext } from "./body-context.js";

/**
 * Slice 11 (#1169n) — emit JS ToInt32 for the f64 currently on top of
 * the value stack. After this runs, the stack holds an i32 whose bit
 * pattern matches what `(value | 0)` would produce in JS — including
 * NaN→0, Infinity→0, and modulo-2^32 wrap for out-of-range inputs.
 *
 * This mirrors the legacy `emitToInt32` helper in
 * `src/codegen/binary-ops.ts:1973`. It needs a single f64 scratch
 * local (from `allocF64Scratch`) to duplicate the truncated value
 * for the modulo-2^32 reduction step.
 *
 * Sequence:
 *   - f64.trunc                  ; truncate fractional part toward zero
 *   - local.tee tmp; local.get tmp
 *                                ; duplicate the trunc'd value
 *   - f64.const 2^32; f64.div; f64.floor; f64.const 2^32; f64.mul; f64.sub
 *                                ; reduce modulo 2^32 → range [0, 2^32)
 *   - i32.trunc_sat_f64_u        ; bit pattern of int32 result
 *
 * NaN handling: trunc(NaN)=NaN, NaN/x=NaN, floor(NaN)=NaN, NaN*x=NaN,
 * x-NaN=NaN, trunc_sat_f64_u(NaN)=0. So NaN→0 falls out naturally
 * without a branch.
 */
// #3499: generic over the sink `S` and expressed only through typed scalar
// emitter primitives. WasmGC/linear still receive the byte-identical Instr
// stream, while non-Wasm sinks can represent the same composite semantics
// without observing raw Wasm instructions. Bytecode legality continues to
// reject the js.bitwise family before any of these primitives are called.
//
// (#3739) `S = Instr[]` (WasmGC and linear both use this sink type — see
// `linear-emitter.ts`'s own comment on `emitBinary` for the shared-sink
// rationale) takes the conversion that `emitToInt32` in `src/codegen/binary-ops.ts`
// uses too (`emitWasmInt32Coercion`, #8485). The float-based algorithm below
// (f64.div/f64.floor/f64.mul) never gets tiered up by V8 in a tight loop.
// Non-Instr[] sinks (Porffor) keep the portable float-based algorithm: Porffor
// doesn't model i64 bit-cast/shift ops in its expression tree, and extending
// it to do so is out of scope here (see plan/issues/3739 for the follow-up).
function emitJsToInt32<S>(
  emitter: BackendEmitter<S>,
  out: S,
  allocF64Scratch: () => number,
  allocI64Scratch: () => WasmInt32CoercionScratch,
): void {
  if (Array.isArray(out)) {
    const wasmOut = out as LoweredInstr[];
    emitWasmInt32Coercion(wasmOut, allocI64Scratch());
    return;
  }
  const tmpLocalIdx = allocF64Scratch();
  // Stack: [f64]
  emitter.emitUnary("f64.trunc", out);
  // Stack: [f64_trunc]
  emitter.emitLocalTee(tmpLocalIdx, out);
  emitter.emitLocalGet(tmpLocalIdx, out);
  // Stack: [f64_trunc, f64_trunc]
  emitter.emitScalarConst("f64", 4294967296, out);
  emitter.emitBinary("f64.div", out);
  emitter.emitUnary("f64.floor", out);
  emitter.emitScalarConst("f64", 4294967296, out);
  emitter.emitBinary("f64.mul", out);
  emitter.emitBinary("f64.sub", out);
  // Stack: [f64_in_range]
  emitter.emitNumericConversion("i32.trunc_sat_f64_u", out);
  // Stack: [i32]
}

type BinaryInstr = Extract<IrInstr, { kind: "binary" }>;

export function emitBinaryInstr<S>(instr: BinaryInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { word } = NUMBER_OPERATORS[instr.op];
  if (word) {
    emitWordOperation(instr, word, ctx, out);
    return;
  }
  ctx.emitValue(instr.lhs, out);
  ctx.emitValue(instr.rhs, out);
  ctx.emitter.emitBinary(instr.op, out);
}

/** Whether `definition` is the constant 0. An untyped literal is an f64 in the IR, also in `x | 0` (#3733). */
const isZero = (definition: IrInstr | undefined): boolean =>
  definition?.kind === "const" &&
  (definition.value.kind === "i32" || definition.value.kind === "f64") &&
  definition.value.value === 0;

/**
 * A JS bitwise operator: ToInt32 of each operand, the i32 operation, and its result as an f64. An operand that is an
 * i32 already has gone through ToInt32, is a truth value or an i32 constant, and a result that a pass narrowed to i32
 * stays one, so a chain of these operators computes in i32 (#1126).
 */
function emitWordOperation<S>(instr: BinaryInstr, word: WordOperation, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { emitter } = ctx;
  const isI32 = (type: IrType | null): boolean => type !== null && asVal(type)?.kind === "i32";
  // Each operand is converted as soon as it is there: next to its operand, the conversion can use what that knows.
  const emitWord = (operand: IrValueId): void => {
    ctx.emitValue(operand, out);
    if (isI32(ctx.tryTypeOf(operand))) return;
    ctx.coerceToF64ForBitwise(operand, out);
    emitJsToInt32(emitter, out, ctx.ensureJsBitwiseTmp, ctx.ensureJsBitwiseI64Scratch);
  };
  emitWord(instr.lhs);
  // `x | 0` is how a program says ToInt32, and 0 changes no bit in `x ^ 0` either (#3733).
  if (!((word === "i32.or" || word === "i32.xor") && isZero(ctx.definitionOf(instr.rhs)))) {
    emitWord(instr.rhs);
    emitter.emitI32Bitwise(word, out);
  }
  if (isI32(instr.resultType)) return;
  // `>>>` answers a uint32, everything else an int32.
  emitter.emitNumericConversion(word === "i32.shr_u" ? "f64.convert_i32_u" : "f64.convert_i32_s", out);
}
