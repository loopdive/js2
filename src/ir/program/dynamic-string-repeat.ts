// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import { NATIVE_STRING_MAX_LENGTH } from "../core/string-runtime.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorOf, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";
import { I32 } from "./dynamic-value-chains.js";
import { stringLength } from "./string-positions.js";

/**
 * §22.1.3.18: the receiver's ToString, then ToIntegerOrInfinity(count), a RangeError for a negative or infinite count,
 * then the realm's repeat. A result past the native string limit is the RangeError an engine throws past its own.
 */
export function repeat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, subject, number, n, length] = Array.from({ length: 5 }, b.fresh);
  const binary = (op: IrBinop, lhs: IrValueId, rhs: IrValueId, resultType = BOOLEAN): [IrInstr, IrValueId] => {
    const value = b.fresh();
    return [{ kind: "binary", op, lhs, rhs, result: value, resultType }, value];
  };
  const constant = (value: number): [IrInstr, IrValueId] => {
    const id = b.fresh();
    return [numberConst(value, id), id];
  };
  const rangeError = (message: string) => (r: IrValueId) => {
    const words = b.fresh();
    return [
      b.text(message, words),
      ...rangeErrorOf({ carrier: CARRIER, fresh: b.fresh, text: b.text }, words),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  // ToIntegerOrInfinity is the truncation; a NaN (an absent count's too) passes both tests and narrows to 0.
  const [zero, zeroId] = constant(0);
  const [infinity, infinityId] = constant(Infinity);
  const [limit, limitId] = constant(NATIVE_STRING_MAX_LENGTH);
  const [negative, negativeId] = binary("f64.lt", n, zeroId);
  const [infinite, infiniteId] = binary("f64.eq", n, infinityId);
  const [invalid, invalidId] = binary("i32.or", negativeId, infiniteId);
  const [product, productId] = binary("f64.mul", length, n, F64);
  const [tooLong, tooLongId] = binary("f64.gt", productId, limitId);
  const build = (r: IrValueId): IrInstr[] => {
    const count = b.fresh();
    return [
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: n, result: count, resultType: I32 },
      realmCall("js.object.string-repeat", [subject, count], r),
    ];
  };
  return [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
    { kind: "unary", op: "f64.trunc", rand: number, result: n, resultType: F64 },
    zero,
    infinity,
    negative,
    infinite,
    invalid,
    b.branch(
      invalidId,
      rangeError("Invalid count value"),
      (r) => [
        stringLength(text, length),
        product,
        limit,
        tooLong,
        b.branch(tooLongId, rangeError("Invalid string length"), build, r, CARRIER),
      ],
      result,
      CARRIER,
    ),
  ];
}
