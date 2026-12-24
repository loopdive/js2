// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9039) The checks of the counts the iterator helpers take, in the dynamic-value legalization. */
import type { IrValueId } from "../core/nodes.js";
import type { ArgumentCheck, HelperCall } from "./dynamic-iterator-helper-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { F64, booleanOf, difference, numberConst } from "./dynamic-value-types.js";

type Range = (b: ObjectStaticBuilders, count: IrValueId, name: string) => ArgumentCheck;

/** The numbers from `least` to `most`, and Infinity where `unlimited`; NaN is none of them, and the RangeError. */
const between =
  (least: number, most: number, unlimited: boolean): Range =>
  (b, count, name) => {
    const [first, last, reached, safe, cond] = Array.from({ length: 5 }, b.fresh);
    const [infinity, infinite, bounded] = Array.from({ length: 3 }, b.fresh);
    return {
      instrs: [
        numberConst(least, first),
        numberConst(most, last),
        booleanOf("f64.le", first, count, reached),
        booleanOf("f64.le", count, last, safe),
        ...(unlimited
          ? [
              numberConst(Infinity, infinity),
              booleanOf("f64.eq", count, infinity, infinite),
              booleanOf("i32.or", safe, infinite, bounded),
            ]
          : []),
        booleanOf("i32.and", reached, unlimited ? bounded : safe, cond),
      ],
      cond,
      error: rangeErrorAnswer,
      message: `${name} is out of range`,
    };
  };
export const naturalOrInfinite = between(0, Number.MAX_SAFE_INTEGER, true);
/** The lengths of an array that is not empty. */
export const arraySize = between(1, 2 ** 32 - 1, false);

/**
 * That `value` is a Number without a fraction, unconverted, else the TypeError; it is `count` for the checks after them.
 * `finite`: an infinite one is the TypeError too.
 */
export function integralNumber(
  b: ObjectStaticBuilders,
  { instr }: HelperCall,
  value: IrValueId,
  count: IrValueId,
  name: string,
  finite: boolean,
): ArgumentCheck[] {
  const [fraction, whole, zero, cond] = Array.from({ length: 4 }, b.fresh);
  const invalid = { error: typeErrorAnswer, message: `${name} is not an integral Number` };
  return [
    { ...b.holds(instr, value, ["number"]), ...invalid },
    {
      instrs: [
        b.intrinsic(instr, "js.number.unbox", [value], count),
        { kind: "unary", op: "f64.trunc", rand: count, result: whole, resultType: F64 },
        ...(finite
          ? [
              // Infinity - Infinity is NaN.
              difference(count, whole, fraction),
              numberConst(0, zero),
              booleanOf("f64.eq", fraction, zero, cond),
            ]
          : [booleanOf("f64.eq", count, whole, cond)]),
      ],
      cond,
      ...invalid,
    },
  ];
}
