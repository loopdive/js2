// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** BigInt.asIntN (§21.2.2.1) and BigInt.asUintN (§21.2.2.2) over the realm's exact arithmetic row. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { bigintOf } from "./dynamic-bigint.js";
import { truncatedNumber, nonNegative } from "./dynamic-number-steps.js";
import { bigintArithmetic } from "./dynamic-numeric-operators.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, F64, booleanOf, numberConst } from "./dynamic-value-types.js";

/**
 * ToIndex (§7.1.22) of the argument `bits` into the f64 `result`, with V8's RangeError. Not the realm's row
 * (`js.object.to-index`), which would bring the whole buffer family into the program.
 */
function bitCount(b: ObjectStaticBuilders, instr: IrInstr, bits: IrValueId | undefined, result: IrValueId): IrInstr[] {
  if (bits === undefined) return [numberConst(0, result)];
  const [whole, zero, max, below, above, outside] = Array.from({ length: 6 }, b.fresh);
  return [
    ...truncatedNumber(b, instr, bits, whole),
    numberConst(0, zero),
    numberConst(Number.MAX_SAFE_INTEGER, max),
    booleanOf("f64.lt", whole, zero, below),
    booleanOf("f64.lt", max, whole, above),
    booleanOf("i32.or", below, above, outside),
    b.branch(
      outside,
      (r) => [
        ...rangeErrorAnswer(b, instr, "Invalid value: not (convertible to) a safe integer", b.fresh()),
        numberConst(NaN, r),
      ],
      (r) => nonNegative(b, whole, r),
      result,
      F64,
    ),
  ];
}

/** `value` divided by 2^`bits`, rounded to the nearest, a half up: `((value >> (bits - 1)) + 1) >> 1`. */
function nearestQuotient(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  bits: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [number, one, less, twice, raised] = Array.from({ length: 5 }, b.fresh);
  return [
    numberConst(1, number),
    realmCall("js.object.bigint-from-number", [number], one),
    ...bigintArithmetic(b, instr, "subtract", [bits, one], less),
    ...bigintArithmetic(b, instr, "shiftRight", [value, less], twice),
    ...bigintArithmetic(b, instr, "add", [twice, one], raised),
    ...bigintArithmetic(b, instr, "shiftRight", [raised, one], result),
  ];
}

/**
 * `BigInt.asIntN(bits, bigint)` (`signed`) or `BigInt.asUintN(bits, bigint)`: the value less its multiple of 2^bits,
 * `v - (q << bits)`. `q` is `v >> bits`, signed {@link nearestQuotient}. With 0 bits `q` is `v` in both, and the
 * answer 0.
 */
export const bigintAsWidth =
  (signed: boolean) =>
  (b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] => {
    const [count, value, bits, quotient, multiple] = Array.from({ length: 5 }, b.fresh);
    b.kinds.learn(result, ["bigint"]);
    return [
      ...bitCount(b, instr, args[0], count),
      ...bigintOf(b, instr, args[1], value, "reject"),
      realmCall("js.object.bigint-from-number", [count], bits),
      ...(signed
        ? nearestQuotient(b, instr, value, bits, quotient)
        : bigintArithmetic(b, instr, "shiftRight", [value, bits], quotient)),
      ...bigintArithmetic(b, instr, "shiftLeft", [quotient, bits], multiple),
      ...bigintArithmetic(b, instr, "subtract", [value, multiple], result),
    ];
  };
