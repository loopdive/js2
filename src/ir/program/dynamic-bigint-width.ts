// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** BigInt.asIntN (§21.2.2.1) and BigInt.asUintN (§21.2.2.2) over the realm's exact arithmetic row. */
import type { BigIntArithmetic } from "../../shared/contracts/bigint-arithmetic.js";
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

/**
 * `BigInt.asIntN(bits, bigint)` (`signed`) or `BigInt.asUintN(bits, bigint)`: the value less its multiple of 2^bits,
 * `v - (q << bits)`. `q` is `v >> bits`; signed it is rounded to the nearest, a half up: `((v >> (bits - 1)) + 1) >> 1`.
 * With 0 bits `q` is `v` in both, and the answer 0.
 */
export const bigintAsWidth =
  (signed: boolean) =>
  (b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] => {
    const [count, value, bits] = [b.fresh(), b.fresh(), b.fresh()];
    const steps: IrInstr[] = [];
    const bigint = (number: IrValueId): IrValueId => {
      const held = b.fresh();
      steps.push(realmCall("js.object.bigint-from-number", [number], held));
      return held;
    };
    const step = (operation: BigIntArithmetic, left: IrValueId, right: IrValueId, into = b.fresh()): IrValueId => {
      steps.push(...bigintArithmetic(b, instr, operation, [left, right], into));
      return into;
    };
    steps.push(
      ...bitCount(b, instr, args[0], count),
      ...bigintOf(b, instr, args[1], value, "reject"),
      realmCall("js.object.bigint-from-number", [count], bits),
    );
    const quotient = (): IrValueId => {
      if (!signed) return step("shiftRight", value, bits);
      const number = b.fresh();
      steps.push(numberConst(1, number));
      const one = bigint(number);
      return step("shiftRight", step("add", step("shiftRight", value, step("subtract", bits, one)), one), one);
    };
    b.kinds.learn(result, ["bigint"]);
    step("subtract", value, step("shiftLeft", quotient(), bits), result);
    return steps;
  };
