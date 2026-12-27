// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `binary`: arithmetic, comparison and the JS bitwise operators, whose f64 operands pass through ToInt32 first.
 */
import { emitWasmInt32Coercion } from "../backend/wasm-int32-coercion.js";
import { NUMBER_OPERATORS, type WordOperation } from "../core/number-operators.js";
import { type IrInstr, type IrType, asVal } from "../nodes.js";
import type { IrBodyLoweringContext } from "./body-context.js";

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
  const {
    emitter,
    emitValue,
    coerceToF64ForBitwise,
    tryTypeOf,
    definitionOf,
    requireInstrSink,
    ensureJsBitwiseRhs,
    ensureJsBitwiseI64Scratch,
  } = ctx;
  const emitToInt32 = (): void => emitWasmInt32Coercion(requireInstrSink(out), ensureJsBitwiseI64Scratch());
  const isI32 = (type: IrType | null): boolean => type !== null && asVal(type)?.kind === "i32";
  const lhsIsI32 = isI32(tryTypeOf(instr.lhs));
  const rhsIsI32 = isI32(tryTypeOf(instr.rhs));

  emitValue(instr.lhs, out);
  if (lhsIsI32 && rhsIsI32) {
    emitValue(instr.rhs, out);
    emitter.emitI32Bitwise(word, out);
  } else if ((word === "i32.or" || word === "i32.xor") && isZero(definitionOf(instr.rhs))) {
    // `x | 0` is how a program says ToInt32, and 0 changes no bit in `x ^ 0` either (#3733).
    if (!lhsIsI32) {
      coerceToF64ForBitwise(instr.lhs, out);
      emitToInt32();
    }
  } else {
    // ToInt32 takes an f64 (#1303).
    if (!lhsIsI32) coerceToF64ForBitwise(instr.lhs, out);
    emitValue(instr.rhs, out);
    if (!rhsIsI32) coerceToF64ForBitwise(instr.rhs, out);
    // Wasm has no swap: the right operand waits in a local during ToInt32 of the left one.
    const rhsSlot = ensureJsBitwiseRhs(rhsIsI32);
    emitter.emitLocalSet(rhsSlot, out);
    if (!lhsIsI32) emitToInt32();
    emitter.emitLocalGet(rhsSlot, out);
    if (!rhsIsI32) emitToInt32();
    emitter.emitI32Bitwise(word, out);
  }
  if (isI32(instr.resultType)) return;
  // `>>>` answers a uint32, everything else an int32.
  emitter.emitNumericConversion(word === "i32.shr_u" ? "f64.convert_i32_u" : "f64.convert_i32_s", out);
}
