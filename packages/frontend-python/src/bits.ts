// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's signed bit operations. The exact integer range needs one sign bit and 53 value bits. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { IntRange, PythonBody, PythonValue } from "./body.js";
import { checkedInt, isShort, MAX_INT, numberOf, rangeOf } from "./numbers.js";
import { isShift, type BitOperator } from "./syntax.js";
import { F64, I64, irTypeOf } from "./types.js";

const MASKS = { "&": "i64.and", "|": "i64.or", "^": "i64.xor" } as const;
type MaskOperator = keyof typeof MASKS;
const TRUTHS = { "&": "i32.and", "|": "i32.or", "^": "i32.ne" } as const;

export function combined(body: PythonBody, op: BitOperator, left: PythonValue, right: PythonValue): PythonValue {
  if (isShift(op)) return shifted(body, op, numberOf(body, left), numberOf(body, right));
  if (left.type === "bool" && right.type === "bool")
    return { type: "bool", id: body.builder.emitBinary(TRUTHS[op], left.id, right.id, irTypeOf("bool")) };
  const { id, range } = masked(body, op, left, right);
  return checkedInt(body, id, range);
}

/** Whether `left op right` can be beyond the bound of `int`. */
export const canBeTooLong = (op: BitOperator, left: PythonValue, right: PythonValue): boolean =>
  op === "<<" || (op !== ">>" && !isShort(rangeOfMasked(op, left, right)));

function rangeOfMasked(op: MaskOperator, left: PythonValue, right: PythonValue): IntRange {
  const [a, b] = [left, right].map((value) => value.type !== "bool" && rangeOf(value).min < 0);
  // Clearing every low bit of a negative number can produce -2**53.
  const canClear = op === "&" ? a && b : op === "^" && (a || b);
  return { min: canClear ? -MAX_INT - 1 : -MAX_INT, max: MAX_INT };
}

/** The exact result and where it lies. */
export function masked(
  body: PythonBody,
  op: MaskOperator,
  left: PythonValue,
  right: PythonValue,
): { id: IrValueId; range: IntRange } {
  const { builder } = body;
  const bits = (value: PythonValue) => builder.emitUnary("i64.trunc_f64_s", numberOf(body, value).id, I64);
  const result = builder.emitBinary(MASKS[op], bits(left), bits(right), I64);
  return { id: builder.emitUnary("f64.convert_i64_s", result, F64), range: rangeOfMasked(op, left, right) };
}

function shifted(body: PythonBody, op: "<<" | ">>", value: PythonValue, count: PythonValue): PythonValue {
  const { builder } = body;
  const integer = (value: bigint) => builder.emitConst({ kind: "i64", value }, I64);
  let by = builder.emitUnary("i64.trunc_f64_s", count.id, I64);
  const { min, max } = rangeOf(count);
  if (min < 0) body.failIf(builder.emitBinary("i64.lt_s", by, integer(0n), irTypeOf("bool")), "_negative_shift");
  // Wasm takes the count modulo 64. At 53 a right shift has only the sign left
  // and a left shift already overflows for every nonzero input.
  if (max > 53) {
    const limit = integer(53n);
    by = builder.emitSelect(builder.emitBinary("i64.gt_s", by, limit, irTypeOf("bool")), limit, by, I64);
  }
  if (op === ">>") {
    const bits = builder.emitUnary("i64.trunc_f64_s", value.id, I64);
    const result = builder.emitBinary("i64.shr_s", bits, by, I64);
    return { type: "int", id: builder.emitUnary("f64.convert_i64_s", result, F64) };
  }
  // Shift the factor, not the input, so no high bits wrap before the overflow check.
  const factor = builder.emitBinary("i64.shl", integer(1n), by, I64);
  const product = builder.emitBinary("f64.mul", value.id, builder.emitUnary("f64.convert_i64_s", factor, F64), F64);
  return checkedInt(body, product, { min: -Infinity, max: Infinity });
}
