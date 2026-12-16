// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { NATIVE_STRING_MAX_LENGTH } from "../core/string-runtime.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, realmErrorAnswer } from "./dynamic-realm-calls.js";
import { I32, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { stringLength } from "./string-positions.js";

/**
 * §22.1.3.18: the receiver's ToString, then ToIntegerOrInfinity(count), a RangeError for a negative or infinite count,
 * then the realm's repeat. A result past the native string limit is the RangeError an engine throws past its own.
 */
export function repeat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, subject, number, n, zero, infinity, negative, infinite, invalid] = Array.from({ length: 9 }, b.fresh);
  const rangeError =
    (message: string): Arm =>
    (r) =>
      realmErrorAnswer(b, "js.object.create-range-error", instr, message, r);
  const build: Arm = (r) => {
    const count = b.fresh();
    return [
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: n, result: count, resultType: I32 },
      realmCall("js.object.string-repeat", [subject, count], r),
    ];
  };
  // The count is valid here, so only the result's length can still be out of range.
  const withinLimit: Arm = (r) => {
    const [length, size, limit, tooLong] = Array.from({ length: 4 }, b.fresh);
    return [
      stringLength(text, length),
      { kind: "binary", op: "f64.mul", lhs: length, rhs: n, result: size, resultType: F64 },
      numberConst(NATIVE_STRING_MAX_LENGTH, limit),
      booleanOf("f64.lt", limit, size, tooLong),
      b.branch(tooLong, rangeError("Invalid string length"), build, r, CARRIER),
    ];
  };
  return [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    // The count is converted here rather than by the realm kernel, which takes an i32: the RangeError tests below
    // need its f64 value (a negative count, Infinity, and the result length count × length).
    ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
    // ToIntegerOrInfinity is the truncation; a NaN (an absent count's too) passes both tests and narrows to 0.
    { kind: "unary", op: "f64.trunc", rand: number, result: n, resultType: F64 },
    numberConst(0, zero),
    numberConst(Infinity, infinity),
    booleanOf("f64.lt", n, zero, negative),
    booleanOf("f64.eq", n, infinity, infinite),
    booleanOf("i32.or", negative, infinite, invalid),
    b.branch(invalid, rangeError("Invalid count value"), withinLimit, result, CARRIER),
  ];
}
