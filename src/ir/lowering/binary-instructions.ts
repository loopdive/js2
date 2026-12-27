// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `binary`: arithmetic, comparison and the JS bitwise operators, whose f64 operands pass through ToInt32 first.
 */
import { emitWasmInt32Coercion } from "../backend/wasm-int32-coercion.js";
import { NUMBER_OPERATORS, type WordOperation } from "../core/number-operators.js";
import { type IrInstr, type IrType, type IrValueId, asVal } from "../nodes.js";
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
  const { emitter } = ctx;
  const isI32 = (type: IrType | null): boolean => type !== null && asVal(type)?.kind === "i32";
  // Each operand is converted as soon as it is there: next to its operand, the conversion can use what that knows.
  const emitWord = (operand: IrValueId): void => {
    ctx.emitValue(operand, out);
    if (isI32(ctx.tryTypeOf(operand))) return;
    ctx.coerceToF64ForBitwise(operand, out);
    emitWasmInt32Coercion(ctx.requireInstrSink(out), ctx.ensureJsBitwiseI64Scratch());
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
