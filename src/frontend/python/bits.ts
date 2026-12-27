// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's signed bit operations. The exact integer range needs one sign bit and 53 value bits. */
import type { PythonBody, PythonValue } from "./body.js";
import { checkedInt, MAX_INT, numberOf, rangeOf } from "./numbers.js";
import { isShift, type BitOperator } from "./syntax.js";
import { F64, I64, irTypeOf } from "./types.js";

const MASKS = { "&": "i64.and", "|": "i64.or", "^": "i64.xor" } as const;
const TRUTHS = { "&": "i32.and", "|": "i32.or", "^": "i32.ne" } as const;

export function combined(body: PythonBody, op: BitOperator, left: PythonValue, right: PythonValue): PythonValue {
  const { builder } = body;
  if (isShift(op)) return shifted(body, op, numberOf(body, left), numberOf(body, right));
  if (left.type === "bool" && right.type === "bool")
    return { type: "bool", id: builder.emitBinary(TRUTHS[op], left.id, right.id, irTypeOf("bool")) };
  const bits = (value: PythonValue) => builder.emitUnary("i64.trunc_f64_s", numberOf(body, value).id, I64);
  const result = builder.emitBinary(MASKS[op], bits(left), bits(right), I64);
  // Clearing every low bit of a negative number can produce -2**53.
  return checkedInt(body, builder.emitUnary("f64.convert_i64_s", result, F64), {
    min: op === "|" ? -MAX_INT : -MAX_INT - 1,
    max: MAX_INT,
  });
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
